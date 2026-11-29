"""值守交接确认窗口的核心语义。

窗口规则(相对班次结束时间,可由 config 调整):
  开窗 open_at  = end_at - open_before_minutes
  关窗 close_at = end_at + close_after_minutes
  now <  open_at  -> before_window : 不可补记、不可确认
  open <= now <= close -> in_window: 补记写入当班、可确认
  now >  close_at -> after_window  : 补记保留来源班次、进入待确认,不可确认

确认:窗口内固定当班全部记录;确认后只能以更正链方式修订。
幂等:补记/更正按客户端 key 去重,确认按班次去重,重复请求返回首次结果。
"""
from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any, Optional

BEFORE = "before_window"
IN = "in_window"
AFTER = "after_window"


class DomainError(Exception):
    def __init__(self, code: str, message: str, status: int = 409, **extra: Any):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status
        self.extra = extra


# ---------- 窗口 ----------

def window_of(shift: dict, config: dict) -> dict:
    end = datetime.fromisoformat(shift["end_at"])
    open_at = end - timedelta(minutes=config["open_before_minutes"])
    close_at = end + timedelta(minutes=config["close_after_minutes"])
    return {"open_at": open_at.isoformat(), "close_at": close_at.isoformat()}


def window_state(shift: dict, config: dict, now: datetime) -> str:
    w = window_of(shift, config)
    if now < datetime.fromisoformat(w["open_at"]):
        return BEFORE
    if now <= datetime.fromisoformat(w["close_at"]):
        return IN
    return AFTER


def operable_status(shift: dict, config: dict, now: datetime) -> dict:
    state = window_state(shift, config, now)
    confirmed = shift["status"] == "confirmed"
    return {
        "window": window_of(shift, config),
        "window_state": state,
        "shift_status": shift["status"],
        "can_supplement": state == IN,
        "can_confirm": state == IN and not confirmed,
        "late_supplement_goes_to": "pending_confirmation" if state == AFTER else None,
    }


# ---------- 班次与待交接记录 ----------

def upsert_shifts(data: dict, shifts: list[dict]) -> list[dict]:
    out = []
    for s in shifts:
        existing = data["shifts"].get(s["id"])
        if existing:
            existing.update({"name": s["name"], "start_at": s["start_at"], "end_at": s["end_at"]})
            out.append(existing)
        else:
            row = {
                "id": s["id"],
                "name": s["name"],
                "start_at": s["start_at"],
                "end_at": s["end_at"],
                "status": "open",
                "confirmed_at": None,
                "seq": data["seq"] + 1,
            }
            data["seq"] += 1
            data["shifts"][s["id"]] = row
            out.append(row)
    return out


def add_records(data: dict, shift_id: str, records: list[dict]) -> list[dict]:
    shift = _shift(data, shift_id)
    if shift["status"] == "confirmed":
        raise DomainError("shift_confirmed", f"班次 {shift_id} 已确认,不能再录入待交接记录")
    out = []
    for r in records:
        if r["id"] in data["records"]:
            raise DomainError("record_exists", f"记录 {r['id']} 已存在", 409)
        data["seq"] += 1
        row = {
            "id": r["id"],
            "shift_id": shift_id,
            "content": r["content"],
            "seq": data["seq"],
        }
        data["records"][r["id"]] = row
        out.append(row)
    return out


# ---------- 补记 ----------

def add_supplement(data: dict, shift_id: str, key: str, content: str, now: datetime) -> dict:
    shift = _shift(data, shift_id)
    for sup in data["supplements"].values():
        if sup["key"] == key:
            # 幂等:同一 key 重复提交,返回首次结果,不重新判定窗口
            return {**sup, "idempotent_replay": True}

    state = window_state(shift, data["config"], now)
    if state == BEFORE:
        raise DomainError(
            "window_not_open",
            f"班次 {shift_id} 确认窗口未开启,补记被拒绝",
            409,
            window=window_of(shift, data["config"]),
        )
    data["seq"] += 1
    sup = {
        "id": f"sup-{data['seq']}",
        "key": key,
        "shift_id": shift_id,          # 来源班次,始终保留
        "content": content,
        "submitted_at": now.isoformat(),
        "window_state_at_submit": state,
        # 窗口内 -> 写入当班;窗口后 -> 待确认,不混入当班有效记录
        "status": "effective" if state == IN else "pending_confirmation",
        "accepted_at": None,
        "seq": data["seq"],
    }
    data["supplements"][sup["id"]] = sup
    return {**sup, "idempotent_replay": False}


def accept_supplement(data: dict, sup_id: str, now: datetime) -> dict:
    sup = _supplement(data, sup_id)
    if sup["status"] == "effective":
        return {**sup, "idempotent_replay": True}
    data["seq"] += 1
    sup["status"] = "effective"
    sup["accepted_at"] = now.isoformat()
    sup["seq"] = data["seq"]
    return {**sup, "idempotent_replay": False}


# ---------- 确认 ----------

def confirm_shift(data: dict, shift_id: str, now: datetime) -> dict:
    shift = _shift(data, shift_id)
    if shift["status"] == "confirmed":
        # 幂等:重复确认返回首次确认结果
        return {"shift_id": shift_id, "status": "confirmed",
                "confirmed_at": shift["confirmed_at"], "idempotent_replay": True}
    state = window_state(shift, data["config"], now)
    if state != IN:
        raise DomainError(
            "window_not_open",
            f"班次 {shift_id} 当前处于 {state},不能确认",
            409,
            window=window_of(shift, data["config"]),
        )
    data["seq"] += 1
    shift["status"] = "confirmed"
    shift["confirmed_at"] = now.isoformat()
    fixed_records = [r["id"] for r in data["records"].values() if r["shift_id"] == shift_id]
    fixed_supplements = [
        s["id"] for s in data["supplements"].values()
        if s["shift_id"] == shift_id and s["status"] == "effective"
    ]
    return {
        "shift_id": shift_id,
        "status": "confirmed",
        "confirmed_at": shift["confirmed_at"],
        "fixed_records": sorted(fixed_records),
        "fixed_supplements": sorted(fixed_supplements),
        "idempotent_replay": False,
    }


# ---------- 更正链 ----------

def add_correction(data: dict, target_type: str, target_id: str,
                   key: str, content: str, now: datetime) -> dict:
    for cor in data["corrections"].values():
        if cor["key"] == key:
            return {**cor, "idempotent_replay": True}

    root = _resolve_root(data, target_type, target_id)
    shift = _shift(data, root["shift_id"])
    if shift["status"] != "confirmed":
        raise DomainError(
            "shift_not_confirmed",
            f"班次 {shift['id']} 未确认,不能发起更正;确认后记录即固定,只能更正",
            409,
        )
    data["seq"] += 1
    cor = {
        "id": f"cor-{data['seq']}",
        "key": key,
        "target_type": target_type,   # record | supplement | correction
        "target_id": target_id,
        "root_type": root["type"],
        "root_id": root["id"],
        "shift_id": root["shift_id"],
        "content": content,
        "created_at": now.isoformat(),
        "seq": data["seq"],
    }
    data["corrections"][cor["id"]] = cor
    return {**cor, "idempotent_replay": False}


def correction_chain(data: dict, root_type: str, root_id: str) -> dict:
    """原记录 + 全部更正(按提交序),链尾为当前有效版本。"""
    root = _resolve_root(data, root_type, root_id)
    chain = [{
        "type": root["type"],
        "id": root["id"],
        "content": root["content"],
        "seq": root["seq"],
        "is_current_effective": False,
    }]
    descendants = [
        c for c in data["corrections"].values()
        if c["root_type"] == root_type and c["root_id"] == root_id
    ]
    descendants.sort(key=lambda c: c["seq"])
    for c in descendants:
        chain.append({
            "type": "correction",
            "id": c["id"],
            "target_type": c["target_type"],
            "target_id": c["target_id"],
            "content": c["content"],
            "created_at": c["created_at"],
            "seq": c["seq"],
            "is_current_effective": False,
        })
    if chain:
        chain[-1]["is_current_effective"] = True
    return {
        "root": {"type": root_type, "id": root_id},
        "shift_id": root["shift_id"],
        "chain": chain,
        "current_effective": chain[-1] if chain else None,
    }


# ---------- 查询 ----------

def shift_records_view(data: dict, shift_id: str, now: datetime) -> dict:
    shift = _shift(data, shift_id)
    records = sorted(
        (r for r in data["records"].values() if r["shift_id"] == shift_id),
        key=lambda r: r["seq"],
    )
    sups = [s for s in data["supplements"].values() if s["shift_id"] == shift_id]
    effective = sorted((s for s in sups if s["status"] == "effective"), key=lambda s: s["seq"])
    pending = sorted(
        (s for s in sups if s["status"] == "pending_confirmation"), key=lambda s: s["seq"]
    )

    def with_chain(item_type: str, item: dict) -> dict:
        chain = correction_chain(data, item_type, item["id"])
        return {
            **item,
            "fixed": shift["status"] == "confirmed",
            "corrections": chain["chain"][1:],
            "current_effective_content": chain["current_effective"]["content"],
            "has_corrections": len(chain["chain"]) > 1,
        }

    return {
        "shift": shift,
        "operable": operable_status(shift, data["config"], now),
        "records": [with_chain("record", r) for r in records],
        "supplements": {
            "effective": [with_chain("supplement", s) for s in effective],
            # 迟到的补记留在这里,保留来源班次,不混入当班有效记录
            "pending_confirmation": pending,
        },
    }


# ---------- 内部 ----------

def _shift(data: dict, shift_id: str) -> dict:
    shift = data["shifts"].get(shift_id)
    if not shift:
        raise DomainError("shift_not_found", f"班次 {shift_id} 不存在", 404)
    return shift


def _supplement(data: dict, sup_id: str) -> dict:
    sup = data["supplements"].get(sup_id)
    if not sup:
        raise DomainError("supplement_not_found", f"补记 {sup_id} 不存在", 404)
    return sup


def _resolve_root(data: dict, target_type: str, target_id: str) -> dict:
    """把 record/supplement/correction 解析到链根,返回 {type, id, shift_id, content, seq}。"""
    if target_type == "record":
        node = data["records"].get(target_id)
        if not node:
            raise DomainError("record_not_found", f"记录 {target_id} 不存在", 404)
        return {"type": "record", **node}
    if target_type == "supplement":
        node = data["supplements"].get(target_id)
        if not node:
            raise DomainError("supplement_not_found", f"补记 {target_id} 不存在", 404)
        if node["status"] != "effective":
            raise DomainError(
                "supplement_not_effective",
                f"补记 {target_id} 仍在待确认,不能对其更正",
                409,
            )
        return {"type": "supplement", **node}
    if target_type == "correction":
        node = data["corrections"].get(target_id)
        if not node:
            raise DomainError("correction_not_found", f"更正 {target_id} 不存在", 404)
        return _resolve_root(data, node["root_type"], node["root_id"])
    raise DomainError("bad_target_type", f"未知目标类型 {target_type}", 400)
