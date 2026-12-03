"""纯领域规则：帧号段映射、批次状态演进、更正操作、预览与差异。

这里不碰数据库、不碰 HTTP，所有函数只处理 JSON 可序列化的 state 字典，
方便单测，也保证“按批次回放快照”的语义清晰。
"""

from __future__ import annotations

import copy
from typing import Any, Iterable

from . import seed


class DomainError(Exception):
    """领域规则错误（参数不合法、帧位不存在、顺序不合法等）。"""

    status = 400


class NotFoundError(DomainError):
    status = 404


class ConflictError(DomainError):
    """确认更正时发现与已公布批次冲突；report 描述后提交者会看到的改动。"""

    status = 409

    def __init__(self, message: str, report: dict[str, Any]):
        super().__init__(message)
        self.report = report


# ---------------------------------------------------------------------------
# 基础查找
# ---------------------------------------------------------------------------

def reel_map(state: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {r["reel_id"]: r for r in state["reels"]}


def book_map(state: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {b["book_id"]: b for b in state["books"]}


def frame_key(reel_id: str, frame: int) -> str:
    return f"{reel_id}:{frame}"


def frame_label(reel_id: str, frame: int) -> str:
    return f"{reel_id}:F{frame:02d}"


def segment_at(state: dict[str, Any], reel_id: str, frame: int) -> dict[str, Any] | None:
    """返回包含该固定帧位的帧号段（段间帧位首尾相接，不重叠）。"""
    for seg in state["segments"]:
        if seg["reel_id"] == reel_id and seg["frame_start"] <= frame <= seg["frame_end"]:
            return seg
    return None


def page_of_frame(state: dict[str, Any], reel_id: str, frame: int) -> int | None:
    """帧号段内一帧对一页连续映射：page = page_start + (frame - frame_start)。"""
    seg = segment_at(state, reel_id, frame)
    if seg is None:
        return None
    return int(seg["page_start"]) + (int(frame) - int(seg["frame_start"]))


def effective_frame_status(
    state: dict[str, Any], reel_id: str, frame: int
) -> tuple[str, dict[str, Any] | None]:
    """返回 (归一化状态, 详情)。

    归一化状态：``present`` / ``missing``。
    缺失有两种来源：帧号段本身登记为缺段（帧位保留），或某批次更正把单帧判缺。
    """
    override = state["frame_status_overrides"].get(frame_key(reel_id, frame))
    if override is not None:
        return ("missing" if override.get("status") == "missing" else "present", override)
    seg = segment_at(state, reel_id, frame)
    if seg is not None and seg["status"] == "missing":
        return "missing", {"source": "missing_segment", "segment_id": seg["segment_id"]}
    return "present", None


def legacy_code_for_frame(state: dict[str, Any], reel_id: str, frame: int) -> str | None:
    code = state.get("frame_legacy_codes", {}).get(frame_key(reel_id, frame))
    if code:
        return code
    for copy in state["copies"]:
        if copy["reel_id"] == reel_id and copy["frame"] == frame:
            return copy.get("legacy_code")
    return None


# ---------------------------------------------------------------------------
# 查询视图
# ---------------------------------------------------------------------------

def _copy_public(
    state: dict[str, Any], copy: dict[str, Any], rank: int
) -> dict[str, Any]:
    fstatus, fdetail = effective_frame_status(state, copy["reel_id"], copy["frame"])
    return {
        "rank": rank,
        "copy_id": copy["copy_id"],
        "book_id": copy["book_id"],
        "page": copy["page"],
        "reel_id": copy["reel_id"],
        "frame": copy["frame"],
        "frame_label": frame_label(copy["reel_id"], copy["frame"]),
        "legacy_code": copy.get("legacy_code"),
        "index_edition": copy.get("index_edition"),
        "kind": copy.get("kind"),
        "source_note": copy.get("source_note"),
        "copy_record_status": copy.get("status", "recorded"),
        "frame_status": fstatus,
        "frame_available": fstatus == "present",
        "frame_status_detail": fdetail,
        "is_preferred": rank == 1,
    }


def page_view(state: dict[str, Any], book_id: str, page: int) -> dict[str, Any]:
    """按某一批次的状态构造“按册+页”查询视图：副本按当时确认的首选顺序排列。"""
    key = f"{book_id}:{page}"
    copies = [c for c in state["copies"] if c["book_id"] == book_id and c["page"] == page]
    by_id = {c["copy_id"]: c for c in copies}

    order = list(state["preferences"].get(key, []))
    ordered_ids = [cid for cid in order if cid in by_id]
    # 兜底：新补录但尚未进顺序的副本排在末尾，保证每份副本都可追到。
    for c in copies:
        if c["copy_id"] not in ordered_ids:
            ordered_ids.append(c["copy_id"])

    ordered_copies = [
        _copy_public(state, by_id[cid], rank)
        for rank, cid in enumerate(ordered_ids, start=1)
    ]

    # 帧号段几何映射到本页的全部帧位（含缺段保留帧位）。
    correspondences: list[dict[str, Any]] = []
    for seg in state["segments"]:
        for frame in range(int(seg["frame_start"]), int(seg["frame_end"]) + 1):
            mapped_page = int(seg["page_start"]) + (frame - int(seg["frame_start"]))
            if mapped_page != page:
                continue
            fstatus, fdetail = effective_frame_status(state, seg["reel_id"], frame)
            correspondences.append(
                {
                    "reel_id": seg["reel_id"],
                    "frame": frame,
                    "frame_label": frame_label(seg["reel_id"], frame),
                    "segment_id": seg["segment_id"],
                    "page": mapped_page,
                    "segment_note": seg.get("note"),
                    "mapping_basis": (
                        f"段 {seg['segment_id']}：帧{seg['frame_start']}→页{seg['page_start']}，"
                        f"段内一帧一页连续递增"
                    ),
                    "frame_status": fstatus,
                    "frame_status_detail": fdetail,
                    "legacy_code": legacy_code_for_frame(state, seg["reel_id"], frame),
                }
            )

    missing_reservations = [m for m in correspondences if m["frame_status"] == "missing"]

    return {
        "book_id": book_id,
        "page": page,
        "page_key": key,
        "preferred": ordered_copies[0] if ordered_copies else None,
        "copies": ordered_copies,
        "other_copies": ordered_copies[1:],
        "copy_count": len(ordered_copies),
        "frame_correspondences": correspondences,
        "missing_frame_reservations": missing_reservations,
        "clue_conflicts": [
            cf for cf in state.get("clue_conflicts", []) if cf.get("page_key") == key
        ],
    }


def frame_view(state: dict[str, Any], reel_id: str, frame: int) -> dict[str, Any]:
    """按“卷+帧”查询：固定帧位、所属帧号段、对应册页、帧状态与旧抄找编号。"""
    reels = reel_map(state)
    if reel_id not in reels:
        raise NotFoundError(f"卷号不存在：{reel_id}（虚构演示只有 {sorted(reels)}）")
    reel = reels[reel_id]
    if not (1 <= int(frame) <= int(reel["frame_count"])):
        raise NotFoundError(
            f"{reel_id} 固定帧位为 1–{reel['frame_count']}，帧 {frame} 不在卷内"
        )

    seg = segment_at(state, reel_id, frame)
    page = page_of_frame(state, reel_id, frame)
    fstatus, fdetail = effective_frame_status(state, reel_id, frame)
    citing_copies = [
        c["copy_id"] for c in state["copies"] if c["reel_id"] == reel_id and c["frame"] == frame
    ]
    return {
        "reel_id": reel_id,
        "reel_label": reel["label"],
        "frame": frame,
        "frame_label": frame_label(reel_id, frame),
        "fixed_frame_range": [1, int(reel["frame_count"])],
        "segment": seg,
        "book_id": seed.BOOK_ID if page is not None else None,
        "page": page,
        "mapping_basis": (
            f"帧号段 {seg['segment_id']}：帧{seg['frame_start']} 对应册页 {seg['page_start']}，"
            f"故帧{frame} 对应第 {page} 页"
            if seg is not None and page is not None
            else "该帧位不属于任何登记帧号段（片头/校验帧，不对应册内页码）"
        ),
        "frame_status": fstatus,
        "frame_status_detail": fdetail,
        "legacy_code": legacy_code_for_frame(state, reel_id, frame),
        "indexed_copy_ids": citing_copies,
        "note": (
            "缺段帧位保留：帧号不重排，旧抄找编号仍可用于旧批注索引检索。"
            if fstatus == "missing"
            else reel.get("note")
        ),
    }


def missing_records(state: dict[str, Any]) -> list[dict[str, Any]]:
    """汇总某批次状态下全部缺帧/缺段保留记录（含对应册页与旧抄找号）。"""
    records: list[dict[str, Any]] = []
    for reel in state["reels"]:
        rid = reel["reel_id"]
        for frame in range(1, int(reel["frame_count"]) + 1):
            fstatus, detail = effective_frame_status(state, rid, frame)
            if fstatus != "missing":
                continue
            seg = segment_at(state, rid, frame)
            page = page_of_frame(state, rid, frame)
            records.append(
                {
                    "reel_id": rid,
                    "reel_label": reel["label"],
                    "frame": frame,
                    "frame_label": frame_label(rid, frame),
                    "page": page,
                    "segment_id": seg["segment_id"] if seg else None,
                    "missing_kind": (
                        "segment_gap"
                        if (detail or {}).get("source") == "missing_segment"
                        or (seg and seg["status"] == "missing")
                        else "frame_marked_missing"
                    ),
                    "detail": detail,
                    "legacy_code": legacy_code_for_frame(state, rid, frame),
                    "preserved_position": True,
                }
            )
    return records


# ---------------------------------------------------------------------------
# 更正操作（op）与状态演进
# ---------------------------------------------------------------------------

def _touch_page_keys(op: dict[str, Any], state: dict[str, Any]) -> set[str]:
    """返回一个操作会影响到的册页键集合，用于预览与冲突重叠判定。"""
    otype = op.get("type")
    if otype == "set_preference":
        return {f"{op['book_id']}:{int(op['page'])}"}
    if otype == "add_copy":
        c = op.get("copy") or {}
        return {f"{c.get('book_id')}:{int(c.get('page'))}"}
    if otype in ("mark_frame_missing", "restore_frame"):
        page = page_of_frame(state, op["reel_id"], int(op["frame"]))
        return {f"{seed.BOOK_ID}:{page}"} if page is not None else set()
    return set()


def _op_description(op: dict[str, Any]) -> str:
    otype = op.get("type")
    if otype == "mark_frame_missing":
        return f"标记 {frame_label(op['reel_id'], int(op['frame']))} 缺失（{op.get('reason', '复核判缺')}）"
    if otype == "restore_frame":
        return f"恢复 {frame_label(op['reel_id'], int(op['frame']))} 为可读"
    if otype == "set_preference":
        order = " → ".join(op.get("order", []))
        return f"第 {op['page']} 页确认首选顺序：{order}"
    if otype == "add_copy":
        c = op["copy"]
        return (
            f"补录副本 {c.get('copy_id') or '(自动编号)'}："
            f"第 {c['page']} 页 ← {frame_label(c['reel_id'], int(c['frame']))}"
        )
    return f"未知操作 {otype!r}"


def apply_op(state: dict[str, Any], op: dict[str, Any]) -> str:
    """在 state 上就地应用单个更正操作，返回人类可读的操作说明。"""
    if not isinstance(op, dict) or "type" not in op:
        raise DomainError("每个更正操作必须包含 type 字段")
    otype = op["type"]

    if otype == "mark_frame_missing":
        rid = op.get("reel_id")
        frame = int(op.get("frame"))
        if rid not in reel_map(state):
            raise DomainError(f"操作引用了不存在的卷号：{rid!r}")
        reel = reel_map(state)[rid]
        if not (1 <= frame <= int(reel["frame_count"])):
            raise DomainError(f"{rid} 没有帧 {frame}（固定帧位 1–{reel['frame_count']}）")
        state["frame_status_overrides"][frame_key(rid, frame)] = {
            "status": "missing",
            "reason": op.get("reason", "复核标记该帧缺失"),
            "marked_by": op.get("submitter"),
        }
        return _op_description(op)

    if otype == "restore_frame":
        rid = op.get("reel_id")
        frame = int(op.get("frame"))
        state["frame_status_overrides"].pop(frame_key(rid, frame), None)
        return _op_description(op)

    if otype == "set_preference":
        book_id = op.get("book_id")
        page = int(op.get("page"))
        key = f"{book_id}:{page}"
        if book_id not in book_map(state):
            raise DomainError(f"操作引用了不存在的册号：{book_id!r}")
        page_copies = [c for c in state["copies"] if c["book_id"] == book_id and c["page"] == page]
        ids = {c["copy_id"] for c in page_copies}
        order = op.get("order")
        if not isinstance(order, list) or not order:
            raise DomainError("set_preference 需要非空的 order（副本 id 的有序列表）")
        if len(order) != len(set(order)):
            raise DomainError("首选顺序中出现了重复副本")
        missing = [cid for cid in order if cid not in ids]
        if missing:
            raise DomainError(f"首选顺序包含第 {page} 页不存在的副本：{missing}")
        if set(order) != ids:
            raise DomainError(
                f"首选顺序必须覆盖第 {page} 页的全部 {len(ids)} 份副本，"
                f"当前给了 {len(order)} 份；不允许把任一副本抹掉"
            )
        state["preferences"][key] = list(order)
        return _op_description(op)

    if otype == "add_copy":
        c = op.get("copy")
        if not isinstance(c, dict):
            raise DomainError("add_copy 需要 copy 对象")
        book_id = c.get("book_id")
        page = int(c.get("page"))
        rid = c.get("reel_id")
        frame = int(c.get("frame"))
        if book_id not in book_map(state):
            raise DomainError(f"补录副本引用不存在的册号：{book_id!r}")
        if rid not in reel_map(state):
            raise DomainError(f"补录副本引用不存在的卷号：{rid!r}")
        reel = reel_map(state)[rid]
        if not (1 <= frame <= int(reel["frame_count"])):
            raise DomainError(f"补录副本引用 {rid} 不存在的帧 {frame}")
        copy_id = c.get("copy_id") or f"CP-{book_id}-P{page}-{rid}F{frame}"
        if any(x["copy_id"] == copy_id for x in state["copies"]):
            raise DomainError(f"副本编号已存在：{copy_id}")
        new_copy = {
            "copy_id": copy_id,
            "book_id": book_id,
            "page": page,
            "reel_id": rid,
            "frame": frame,
            "legacy_code": c.get("legacy_code") or legacy_code_for_frame(state, rid, frame),
            "index_edition": c.get("index_edition") or "补录更正批次",
            "kind": c.get("kind", "supplement"),
            "status": "recorded",
            "source_note": c.get("source_note", "补录的接头重拍副本"),
            "created_batch": c.get("created_batch"),
        }
        state["copies"].append(new_copy)
        key = f"{book_id}:{page}"
        order = state["preferences"].setdefault(key, [])
        if copy_id not in order:
            if c.get("prefer"):
                order.insert(0, copy_id)
            else:
                order.append(copy_id)
        return _op_description(op)

    raise DomainError(f"不支持的更正操作类型：{otype!r}")


def apply_ops(state: dict[str, Any], ops: Iterable[dict[str, Any]]) -> list[str]:
    descriptions = []
    for op in ops:
        descriptions.append(apply_op(state, op))
    return descriptions


# ---------------------------------------------------------------------------
# 预览与差异
# ---------------------------------------------------------------------------

def _order_labels(view: dict[str, Any]) -> list[str]:
    return [c["frame_label"] for c in view["copies"]]


def _diff_page(before: dict[str, Any], after: dict[str, Any]) -> dict[str, Any]:
    changes: list[dict[str, Any]] = []

    b_pref = before["preferred"]["frame_label"] if before["preferred"] else None
    a_pref = after["preferred"]["frame_label"] if after["preferred"] else None
    if b_pref != a_pref:
        changes.append(
            {
                "field": "preferred_copy",
                "label": "首选副本",
                "before": b_pref,
                "after": a_pref,
                "lines": [f"首选：{b_pref} → {a_pref}"],
            }
        )

    b_order = _order_labels(before)
    a_order = _order_labels(after)
    if b_order != a_order:
        lines = [f"首选顺序：{' > '.join(b_order) or '（无）'}", f"确认顺序：{' > '.join(a_order) or '（无）'}"]
        changes.append(
            {"field": "preference_order", "label": "首选顺序", "before": b_order, "after": a_order, "lines": lines}
        )

    b_frames = {c["frame_label"]: c["frame_status"] for c in before["copies"]}
    a_frames = {c["frame_label"]: c["frame_status"] for c in after["copies"]}
    for label in sorted(set(b_frames) | set(a_frames)):
        bs, as_ = b_frames.get(label), a_frames.get(label)
        if bs != as_:
            changes.append(
                {
                    "field": "frame_status",
                    "label": f"帧状态 {label}",
                    "before": bs,
                    "after": as_,
                    "lines": [f"帧 {label} 状态：{_status_cn(bs)} → {_status_cn(as_)}"],
                }
            )

    b_ids = {c["copy_id"] for c in before["copies"]}
    a_ids = {c["copy_id"] for c in after["copies"]}
    added = [c for c in after["copies"] if c["copy_id"] not in b_ids]
    removed = [c for c in before["copies"] if c["copy_id"] not in a_ids]
    for c in added:
        changes.append(
            {
                "field": "copy_added",
                "label": "新增副本",
                "before": None,
                "after": c["frame_label"],
                "lines": [f"补录副本 {c['frame_label']}（旧抄找号 {c['legacy_code']}）"],
            }
        )
    for c in removed:
        # 业务上更正永不删除副本，这里只做通用差异保护。
        changes.append(
            {
                "field": "copy_removed",
                "label": "副本移除",
                "before": c["frame_label"],
                "after": None,
                "lines": [f"副本 {c['frame_label']} 被移除（演示流程不应出现）"],
            }
        )

    return {
        "book_id": before["book_id"],
        "page": before["page"],
        "page_key": before["page_key"],
        "changed": bool(changes),
        "changes": changes,
        "lines": [line for ch in changes for line in ch["lines"]],
    }


def _status_cn(status: str | None) -> str:
    return {"present": "可读/在架", "missing": "缺失/缺段"}.get(status or "", status or "未知")


def touched_page_keys(ops: Iterable[dict[str, Any]], base_state: dict[str, Any]) -> set[str]:
    keys: set[str] = set()
    for op in ops:
        keys |= _touch_page_keys(op, base_state)
    return keys


def build_preview(base_state: dict[str, Any], ops: list[dict[str, Any]]) -> dict[str, Any]:
    """在不改变已公布状态的前提下，推演 ops 应用后的差异（预览）。"""
    after = copy.deepcopy(base_state)
    descriptions = apply_ops(after, ops)

    keys = touched_page_keys(ops, base_state)
    affected_pages: list[dict[str, Any]] = []
    for key in sorted(keys):
        book_id, page_s = key.split(":", 1)
        page = int(page_s)
        before_view = page_view(base_state, book_id, page)
        after_view = page_view(after, book_id, page)
        diff = _diff_page(before_view, after_view)
        diff["before_view"] = before_view
        diff["after_view"] = after_view
        affected_pages.append(diff)

    # 帧状态全局差异（覆盖那些不直接落在册页副本上的帧）。
    frame_changes = diff_frame_status_maps(base_state, after)

    return {
        "ops": ops,
        "op_descriptions": descriptions,
        "affected_page_keys": sorted(keys),
        "affected_pages": affected_pages,
        "frame_changes": frame_changes,
        "has_effect": any(p["changed"] for p in affected_pages) or bool(frame_changes),
    }


def effective_frame_map(state: dict[str, Any]) -> dict[str, str]:
    out: dict[str, str] = {}
    for reel in state["reels"]:
        for frame in range(1, int(reel["frame_count"]) + 1):
            status, _ = effective_frame_status(state, reel["reel_id"], frame)
            out[frame_label(reel["reel_id"], frame)] = status
    return out


def diff_frame_status_maps(before: dict[str, Any], after: dict[str, Any]) -> list[dict[str, Any]]:
    bm, am = effective_frame_map(before), effective_frame_map(after)
    changes = []
    for label in sorted(set(bm) | set(am)):
        if bm.get(label) != am.get(label):
            reel_id, frame_s = label.split(":F")
            page = page_of_frame(after, reel_id, int(frame_s))
            changes.append(
                {
                    "frame_label": label,
                    "reel_id": reel_id,
                    "frame": int(frame_s),
                    "page": page,
                    "before": bm.get(label),
                    "after": am.get(label),
                    "lines": [f"帧 {label}：{_status_cn(bm.get(label))} → {_status_cn(am.get(label))}"],
                }
            )
    return changes


def diff_snapshots(before: dict[str, Any], after: dict[str, Any]) -> list[dict[str, Any]]:
    """比较两个批次快照，返回发生变化的册页差异列表（用于冲突归因）。"""
    all_keys = set(before.get("preferences", {})) | set(after.get("preferences", {}))
    before_copy_keys = {f"{c['book_id']}:{c['page']}" for c in before["copies"]}
    after_copy_keys = {f"{c['book_id']}:{c['page']}" for c in after["copies"]}
    all_keys |= before_copy_keys | after_copy_keys

    diffs = []
    for key in sorted(all_keys):
        book_id, page_s = key.split(":", 1)
        page = int(page_s)
        bv = page_view(before, book_id, page)
        av = page_view(after, book_id, page)
        d = _diff_page(bv, av)
        if d["changed"]:
            diffs.append(d)
    # 帧状态变化但该页副本/顺序未变时，也要能归因到对应页。
    for fc in diff_frame_status_maps(before, after):
        if fc["page"] is None:
            continue
        key = f"{seed.BOOK_ID}:{fc['page']}"
        if not any(d["page_key"] == key for d in diffs):
            bv = page_view(before, seed.BOOK_ID, fc["page"])
            av = page_view(after, seed.BOOK_ID, fc["page"])
            d = _diff_page(bv, av)
            d["changes"].append(
                {"field": "frame_status", "label": f"帧状态 {fc['frame_label']}",
                 "before": fc["before"], "after": fc["after"], "lines": fc["lines"]}
            )
            d["lines"].extend(fc["lines"])
            d["changed"] = True
            diffs.append(d)
    return diffs
