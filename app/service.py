"""核心领域逻辑：槽位解析、身份核对、成绩录入、更正、空位规则。

设计要点
--------
1. 槽位（slot）是“身份”，不是固定的队。直接槽记录 team_id，派生槽记录
   “某场的胜者/败者”，当前站着谁在读时沿来源链解析。
2. 成绩（results）以实际参赛的 team_id 落库。一旦某场有有效成绩，它的身份
   即冻结；上游更正不会改写已发生的事实，只会影响尚未出结果的下游槽。
3. 每次变动都把 bracket_meta.version +1。更正必须带 expected_version，
   两人几乎同时更正同一场时，先提交者成功，基于旧签表的后者收到 409。
"""
from __future__ import annotations

import json
import sqlite3
from typing import Any

from .db import write_tx
from .timeutil import now_iso


class ServiceError(Exception):
    """业务错误：携带稳定的英文 code 与中文说明，HTTP 层据此映射状态码。"""

    def __init__(self, code: str, message: str, status: int = 400, extra: dict | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status
        self.extra = extra or {}

    def to_body(self) -> dict[str, Any]:
        body = {"error": {"code": self.code, "message": self.message}}
        body["error"].update(self.extra)
        return body


# ---------------------------------------------------------------------------
# 基础查询
# ---------------------------------------------------------------------------

def _team_map(conn: sqlite3.Connection) -> dict[str, dict]:
    return {
        r["id"]: {"id": r["id"], "name": r["name"]}
        for r in conn.execute("SELECT id, name FROM teams")
    }


def _team_brief(teams: dict[str, dict], team_id: str | None) -> dict | None:
    if team_id is None:
        return None
    return teams.get(team_id, {"id": team_id, "name": team_id})


def get_version(conn: sqlite3.Connection) -> int:
    row = conn.execute("SELECT version FROM bracket_meta WHERE id = 1").fetchone()
    return row["version"]


def list_teams(conn: sqlite3.Connection) -> list[dict]:
    rows = conn.execute("SELECT id, name FROM teams ORDER BY id").fetchall()
    return [{"id": r["id"], "name": r["name"]} for r in rows]


def _get_match(conn: sqlite3.Connection, match_id: str) -> sqlite3.Row:
    row = conn.execute("SELECT * FROM matches WHERE id = ?", (match_id,)).fetchone()
    if row is None:
        raise ServiceError("MATCH_NOT_FOUND", f"比赛 {match_id} 不存在", 404)
    return row


def _active_result(conn: sqlite3.Connection, match_id: str) -> sqlite3.Row | None:
    return conn.execute(
        "SELECT * FROM results WHERE match_id = ? AND is_active = 1", (match_id,)
    ).fetchone()


def _bye_event(conn: sqlite3.Connection, match_id: str, slot: str) -> sqlite3.Row | None:
    return conn.execute(
        "SELECT * FROM bye_events WHERE match_id = ? AND slot = ?", (match_id, slot)
    ).fetchone()


def _bump_version(conn: sqlite3.Connection) -> int:
    conn.execute("UPDATE bracket_meta SET version = version + 1 WHERE id = 1")
    return get_version(conn)


# ---------------------------------------------------------------------------
# 槽位解析与来源链
# ---------------------------------------------------------------------------

def resolve_slot(conn: sqlite3.Connection, match_id: str, slot: str,
                 teams: dict[str, dict], _seen: frozenset[tuple[str, str]] = frozenset()
                 ) -> dict[str, Any]:
    """解析一个槽位当前站着谁，并给出完整来源链。

    返回 {"team": {...}|None, "state": "resolved|empty|waiting", "trail": [...]}
    - resolved：已确定具体队伍
    - empty   ：空位（预设空位，或上游空位传导下来的空来源）
    - waiting ：上游还没出结果，身份待定
    """
    key = (match_id, slot)
    if key in _seen:
        # 理论上不会出现的环，防御性处理。
        return {"team": None, "state": "waiting", "trail": [
            {"kind": "cycle", "match_id": match_id, "slot": slot}]}
    _seen = _seen | {key}

    match = _get_match(conn, match_id)
    source = json.loads(match["slot_a"] if slot == "a" else match["slot_b"])
    trail: list[dict[str, Any]] = [
        {"kind": "slot", "match_id": match_id, "slot": slot, "source": source}
    ]

    if source["type"] == "direct":
        trail.append({"kind": "direct", "team": _team_brief(teams, source["team_id"])})
        return {"team": _team_brief(teams, source["team_id"]),
                "state": "resolved", "trail": trail}

    if source["type"] == "empty":
        trail.append({"kind": "empty", "reason": "预设空位"})
        return {"team": None, "state": "empty", "trail": trail}

    # derived：身份来自上游比赛的胜者/败者
    upstream_id = source["match_id"]
    upstream_slot = source["slot"]
    result = _active_result(conn, upstream_id)
    bye_a = _bye_event(conn, upstream_id, "a")
    bye_b = _bye_event(conn, upstream_id, "b")

    if result is not None:
        team_id = result["winner_team_id"] if upstream_slot == "winner" else result["loser_team_id"]
        trail.append({
            "kind": "result",
            "match_id": upstream_id,
            "role": upstream_slot,
            "team": _team_brief(teams, team_id),
            "result_id": result["id"],
            "frozen": True,
        })
        return {"team": _team_brief(teams, team_id), "state": "resolved", "trail": trail}

    # 上游没有成绩：看空位规则是否已生效
    bye_event = bye_a or bye_b
    if bye_event is not None:
        if upstream_slot == "winner":
            trail.append({
                "kind": "bye",
                "match_id": upstream_id,
                "role": "winner",
                "team": _team_brief(teams, bye_event["source_team_id"]),
                "bye_event_id": bye_event["id"],
            })
            return {"team": _team_brief(teams, bye_event["source_team_id"]),
                    "state": "resolved", "trail": trail}
        trail.append({
            "kind": "empty",
            "reason": f"上游 {upstream_id} 空位轮空，没有败者",
            "via_bye_event_id": bye_event["id"],
        })
        return {"team": None, "state": "empty", "trail": trail}

    # 上游既无成绩也未轮空：沿上游两个槽继续溯源，把来源链讲清楚
    # winner/loser 尚未产生（若上游本身含空位，也要先让空位规则生效或补录成绩）
    sub_a = resolve_slot(conn, upstream_id, "a", teams, _seen)
    sub_b = resolve_slot(conn, upstream_id, "b", teams, _seen)
    trail.append({
        "kind": "waiting",
        "match_id": upstream_id,
        "role": upstream_slot,
        "upstream_slots": [
            {"slot": "a", "state": sub_a["state"],
             "team": sub_a["team"], "trail": sub_a["trail"]},
            {"slot": "b", "state": sub_b["state"],
             "team": sub_b["team"], "trail": sub_b["trail"]},
        ],
        "note": f"上游 {upstream_id} 尚未出结果",
    })
    return {"team": None, "state": "waiting", "trail": trail}


def slot_provenance(conn: sqlite3.Connection, match_id: str, slot: str) -> dict[str, Any]:
    """单独查某个槽位的来源（要求1：空位来源可查）。"""
    _get_match(conn, match_id)  # 不存在直接 404
    teams = _team_map(conn)
    resolved = resolve_slot(conn, match_id, slot, teams)
    return {
        "match_id": match_id,
        "slot": slot,
        "state": resolved["state"],
        "team": resolved["team"],
        "trail": resolved["trail"],
        "bracket_version": get_version(conn),
    }


# ---------------------------------------------------------------------------
# 比赛视图与录入前核对
# ---------------------------------------------------------------------------

def _match_view(conn: sqlite3.Connection, row: sqlite3.Row,
                teams: dict[str, dict]) -> dict[str, Any]:
    a = resolve_slot(conn, row["id"], "a", teams)
    b = resolve_slot(conn, row["id"], "b", teams)
    result = _active_result(conn, row["id"])
    bye_a = _bye_event(conn, row["id"], "a")
    bye_b = _bye_event(conn, row["id"], "b")

    view: dict[str, Any] = {
        "id": row["id"],
        "round": row["round"],
        "name": row["name"],
        "ord": row["ord"],
        "is_bye": bool(row["is_bye"]),
        "slot_a": {
            "source": json.loads(row["slot_a"]),
            "state": a["state"],
            "team": a["team"],
            "trail": a["trail"],
        },
        "slot_b": {
            "source": json.loads(row["slot_b"]),
            "state": b["state"],
            "team": b["team"],
            "trail": b["trail"],
        },
    }

    if bye_a is not None or bye_b is not None:
        ev = bye_a or bye_b
        view["bye_event"] = {
            "id": ev["id"],
            "empty_slot": "a" if bye_a is not None else "b",
            "source_team": _team_brief(teams, ev["source_team_id"]),
            "created_at": ev["created_at"],
        }

    if result is not None:
        view["result"] = {
            "id": result["id"],
            "winner": _team_brief(teams, result["winner_team_id"]),
            "loser": _team_brief(teams, result["loser_team_id"]),
            "winner_score": result["winner_score"],
            "loser_score": result["loser_score"],
            "created_at": result["created_at"],
        }
    return view


def list_matches(conn: sqlite3.Connection) -> dict[str, Any]:
    teams = _team_map(conn)
    rows = conn.execute("SELECT * FROM matches ORDER BY ord").fetchall()
    return {
        "bracket_version": get_version(conn),
        "matches": [_match_view(conn, r, teams) for r in rows],
    }


def get_match(conn: sqlite3.Connection, match_id: str) -> dict[str, Any]:
    teams = _team_map(conn)
    return _match_view(conn, _get_match(conn, match_id), teams)


def entry_check(conn: sqlite3.Connection, match_id: str) -> dict[str, Any]:
    """录入比分前核对两支队当前身份（要求2）。

    三种状态：
    - ready   ：能打，两队身份都已确定
    - waiting ：等上一轮（或空位规则尚未生效）
    - decided ：已有有效结果，重复录入走幂等而不是再建记录
    """
    match = _get_match(conn, match_id)
    teams = _team_map(conn)
    view = _match_view(conn, match, teams)
    result = _active_result(conn, match_id)

    if result is not None:
        return {
            "match_id": match_id,
            "status": "decided",
            "reason": "该场已有有效结果；如需更改请走更正或先撤回",
            "identities": {"slot_a": view["slot_a"]["team"], "slot_b": view["slot_b"]["team"]},
            "existing_result": view["result"],
            "bracket_version": get_version(conn),
        }

    if view.get("bye_event") is not None:
        return {
            "match_id": match_id,
            "status": "decided",
            "reason": "空位规则已生效，该场不战而定，不接受比分录入",
            "identities": {"slot_a": view["slot_a"]["team"], "slot_b": view["slot_b"]["team"]},
            "bye_event": view["bye_event"],
            "bracket_version": get_version(conn),
        }

    a = view["slot_a"]
    b = view["slot_b"]
    if a["state"] == "resolved" and b["state"] == "resolved":
        return {
            "match_id": match_id,
            "status": "ready",
            "reason": "两队身份均已确定，可以录入比分",
            "identities": {"slot_a": a["team"], "slot_b": b["team"]},
            "bracket_version": get_version(conn),
        }

    pending = []
    if a["state"] != "resolved":
        pending.append({"slot": "a", "state": a["state"]})
    if b["state"] != "resolved":
        pending.append({"slot": "b", "state": b["state"]})
    return {
        "match_id": match_id,
        "status": "waiting",
        "reason": "身份未齐：" + "、".join(
            f"{p['slot']} 槽{'为空位' if p['state'] == 'empty' else '等待上一轮'}"
            for p in pending
        ),
        "identities": {"slot_a": a["team"], "slot_b": b["team"]},
        "pending_slots": pending,
        "bracket_version": get_version(conn),
    }


# ---------------------------------------------------------------------------
# 成绩录入 / 撤回
# ---------------------------------------------------------------------------

def _resolve_idempotency(conn: sqlite3.Connection, key: str | None) -> sqlite3.Row | None:
    if not key:
        return None
    row = conn.execute(
        "SELECT r.* FROM idempotency i JOIN results r ON r.id = i.result_id "
        "WHERE i.key = ?", (key,)
    ).fetchone()
    return row


def submit_result(conn: sqlite3.Connection, match_id: str, payload: dict,
                  idempotency_key: str | None = None) -> dict[str, Any]:
    """录入比分。重复发送同一结果只产生一份记录（要求2）。"""
    match = _get_match(conn, match_id)
    winner_id = payload.get("winner_team_id")
    loser_id = payload.get("loser_team_id")
    if not winner_id or not loser_id:
        raise ServiceError("INVALID_PAYLOAD", "必须提供 winner_team_id 与 loser_team_id")
    if winner_id == loser_id:
        raise ServiceError("INVALID_PAYLOAD", "胜者与败者不能是同一支队")

    winner_score = payload.get("winner_score")
    loser_score = payload.get("loser_score")

    with write_tx(conn):
        # 1) 幂等键命中：直接返回既有记录，不再插入
        existing = _resolve_idempotency(conn, idempotency_key)
        if existing is not None:
            return _submitted_response(conn, existing, replayed=True,
                                       reason="幂等键命中，返回既有成绩，未重复建记录")

        result = _active_result(conn, match_id)
        if result is not None:
            # 重复发送同一结果：只保留一份记录，幂等返回
            same_payload = (
                result["winner_team_id"] == winner_id
                and result["loser_team_id"] == loser_id
                and result["winner_score"] == winner_score
                and result["loser_score"] == loser_score
            )
            if same_payload:
                return _submitted_response(
                    conn, result, replayed=True,
                    reason="相同结果已存在，重复提交未再建记录")
            raise ServiceError(
                "MATCH_DECIDED", "该场已有不同的有效结果，不能重复录入；请先撤回或走更正", 409,
                {"existing_result_id": result["id"]},
            )
        if _bye_event(conn, match_id, "a") or _bye_event(conn, match_id, "b"):
            raise ServiceError("MATCH_DECIDED", "该场已由空位规则轮空，不接受比分", 409)

        teams = _team_map(conn)
        a = resolve_slot(conn, match_id, "a", teams)
        b = resolve_slot(conn, match_id, "b", teams)
        if a["state"] != "resolved" or b["state"] != "resolved":
            raise ServiceError(
                "MATCH_NOT_READY", "两队身份尚未确定，不能录入比分", 409,
                {"slot_a_state": a["state"], "slot_b_state": b["state"]},
            )

        current = {a["team"]["id"], b["team"]["id"]}
        if winner_id not in current or loser_id not in current:
            raise ServiceError(
                "IDENTITY_MISMATCH",
                "提交的队伍与当前签表身份不一致，拒绝录入（请先核对槽位来源）", 409,
                {"current_identities": [a["team"], b["team"]]},
            )

        ts = now_iso()
        cur = conn.execute(
            "INSERT INTO results(match_id, winner_team_id, loser_team_id, "
            "winner_score, loser_score, is_active, created_at) VALUES (?,?,?,?,?,1,?)",
            (match_id, winner_id, loser_id, winner_score, loser_score, ts),
        )
        result_id = cur.lastrowid
        if idempotency_key:
            conn.execute(
                "INSERT INTO idempotency(key, result_id, created_at) VALUES (?,?,?)",
                (idempotency_key, result_id, ts),
            )
        version = _bump_version(conn)
        row = conn.execute("SELECT * FROM results WHERE id = ?", (result_id,)).fetchone()

    return _submitted_response(conn, row, replayed=False, reason="成绩已录入",
                               version=version)


def _submitted_response(conn: sqlite3.Connection, result_row: sqlite3.Row,
                        replayed: bool, reason: str, version: int | None = None) -> dict[str, Any]:
    teams = _team_map(conn)
    return {
        "replayed": replayed,
        "reason": reason,
        "result": {
            "id": result_row["id"],
            "match_id": result_row["match_id"],
            "winner": _team_brief(teams, result_row["winner_team_id"]),
            "loser": _team_brief(teams, result_row["loser_team_id"]),
            "winner_score": result_row["winner_score"],
            "loser_score": result_row["loser_score"],
            "created_at": result_row["created_at"],
        },
        "bracket_version": version if version is not None else get_version(conn),
    }


def _downstream_references(conn: sqlite3.Connection, match_id: str) -> list[dict]:
    refs = []
    for r in conn.execute("SELECT id, slot_a, slot_b FROM matches ORDER BY ord"):
        for slot_name, raw in (("a", r["slot_a"]), ("b", r["slot_b"])):
            src = json.loads(raw)
            if src.get("type") == "derived" and src.get("match_id") == match_id:
                refs.append({"match_id": r["id"], "slot": slot_name,
                             "role": src["slot"], "source": src})
    return refs


def withdraw_result(conn: sqlite3.Connection, match_id: str) -> dict[str, Any]:
    """人工撤回成绩。若下游已经基于它冻结了身份，则拒绝并指出先撤谁（要求3）。"""
    _get_match(conn, match_id)
    with write_tx(conn):
        result = _active_result(conn, match_id)
        if result is None:
            raise ServiceError("NO_ACTIVE_RESULT", "该场没有可撤回的有效成绩", 409)

        blocked = []
        for ref in _downstream_references(conn, match_id):
            downstream = _active_result(conn, ref["match_id"])
            if downstream is not None:
                blocked.append({
                    "match_id": ref["match_id"],
                    "result_id": downstream["id"],
                    "reason": f"下游 {ref['match_id']} 已出结果，身份已冻结",
                })
        if blocked:
            raise ServiceError(
                "WITHDRAW_BLOCKED",
                "下游已有结果，不能撤回上游；请先撤回下列比赛的结果", 409,
                {"blocked_by": blocked},
            )

        ts = now_iso()
        conn.execute(
            "UPDATE results SET is_active = 0, withdrawn_at = ? WHERE id = ?",
            (ts, result["id"]),
        )
        version = _bump_version(conn)

    return {
        "withdrawn_result_id": result["id"],
        "match_id": match_id,
        "bracket_version": version,
        "reason": "成绩已撤回，相关下游槽位恢复为按当前签表实时解析",
    }


# ---------------------------------------------------------------------------
# 更正：预览 + 执行（要求3、5）
# ---------------------------------------------------------------------------

def correction_preview(conn: sqlite3.Connection, match_id: str, payload: dict) -> dict[str, Any]:
    """更正前先列出后续哪些场会换队；已出结果的场会挡住更正。"""
    match = _get_match(conn, match_id)
    new_winner_id = payload.get("new_winner_team_id")
    new_loser_id = payload.get("new_loser_team_id")
    if not new_winner_id or not new_loser_id:
        raise ServiceError("INVALID_PAYLOAD",
                           "必须提供 new_winner_team_id 与 new_loser_team_id")
    if new_winner_id == new_loser_id:
        raise ServiceError("INVALID_PAYLOAD", "胜者与败者不能是同一支队")

    teams = _team_map(conn)
    result = _active_result(conn, match_id)
    if result is None:
        if not (_bye_event(conn, match_id, "a") or _bye_event(conn, match_id, "b")):
            raise ServiceError("NO_ACTIVE_RESULT",
                               "该场尚无有效结果，无需更正；请直接录入比分", 409)
        raise ServiceError("BYE_NOT_CORRECTABLE",
                           "空位轮空场不能用比分更正；如需恢复请先重建签表", 409)

    a = resolve_slot(conn, match_id, "a", teams)
    b = resolve_slot(conn, match_id, "b", teams)
    current = {a["team"]["id"], b["team"]["id"]}
    if new_winner_id not in current or new_loser_id not in current:
        raise ServiceError(
            "IDENTITY_MISMATCH",
            "更正后的队伍必须仍是该场当前身份中的两支队", 409,
            {"current_identities": [a["team"], b["team"]]},
        )

    will_change: list[dict] = []
    blocked: list[dict] = []
    for ref in _downstream_references(conn, match_id):
        down_id = ref["match_id"]
        slot_letter = ref["slot"]
        role = ref["role"]
        target_team_id = new_winner_id if role == "winner" else new_loser_id
        downstream_view = _match_view(conn, _get_match(conn, down_id), teams)
        slot_view = downstream_view["slot_a"] if slot_letter == "a" else downstream_view["slot_b"]
        change = {
            "match_id": down_id,
            "slot": slot_letter,
            "role": role,
            "current_team": slot_view["team"],
            "proposed_team": _team_brief(teams, target_team_id),
            "frozen": downstream_view.get("result") is not None,
        }
        if change["current_team"] is None or \
                change["current_team"]["id"] != target_team_id:
            will_change.append(change)
        if downstream_view.get("result") is not None:
            blocked.append({
                "match_id": down_id,
                "result_id": downstream_view["result"]["id"],
                "reason": f"{down_id} 已上报结果，签表身份已冻结，需先人工撤回",
            })

    no_change = (
        result["winner_team_id"] == new_winner_id
        and result["loser_team_id"] == new_loser_id
    )
    return {
        "match_id": match_id,
        "bracket_version": get_version(conn),
        "current_result": {
            "winner": _team_brief(teams, result["winner_team_id"]),
            "loser": _team_brief(teams, result["loser_team_id"]),
            "winner_score": result["winner_score"],
            "loser_score": result["loser_score"],
        },
        "proposed": {
            "winner": _team_brief(teams, new_winner_id),
            "loser": _team_brief(teams, new_loser_id),
        },
        "no_change": no_change,
        "downstream_changes": will_change,
        "blocked_by": blocked,
        "can_apply": not blocked and not no_change,
    }


def apply_correction(conn: sqlite3.Connection, match_id: str, payload: dict) -> dict[str, Any]:
    expected = payload.get("expected_version")
    if expected is None:
        raise ServiceError("VERSION_REQUIRED",
                           "更正必须带 expected_version（先读签表再提交）", 428)
    try:
        expected = int(expected)
    except (TypeError, ValueError):
        raise ServiceError("INVALID_PAYLOAD", "expected_version 必须是整数")

    new_winner_id = payload.get("new_winner_team_id")
    new_loser_id = payload.get("new_loser_team_id")
    new_winner_score = payload.get("new_winner_score")
    new_loser_score = payload.get("new_loser_score")
    note = payload.get("note")

    with write_tx(conn):
        current_version = get_version(conn)
        if current_version != expected:
            raise ServiceError(
                "VERSION_CONFLICT",
                f"签表已被改动（当前版本 {current_version}，你基于的版本 {expected}），"
                "请重新读取签表与更正记录后再试", 409,
                {"current_version": current_version, "expected_version": expected},
            )

        preview = correction_preview(conn, match_id, {
            "new_winner_team_id": new_winner_id,
            "new_loser_team_id": new_loser_id,
        })
        if preview["blocked_by"]:
            raise ServiceError(
                "CORRECTION_BLOCKED",
                "下游已有结果，保留原签表；请先人工撤回下列结果再更正", 409,
                {"blocked_by": preview["blocked_by"],
                 "downstream_changes": preview["downstream_changes"]},
            )
        if preview["no_change"]:
            raise ServiceError("NO_CHANGE", "更正前后胜败者相同，没有需要改动的内容", 400)

        result = _active_result(conn, match_id)
        before_version = current_version
        ts = now_iso()

        # 分数缺省沿用原分数
        wscore = new_winner_score if new_winner_score is not None else result["winner_score"]
        lscore = new_loser_score if new_loser_score is not None else result["loser_score"]

        conn.execute(
            "UPDATE results SET winner_team_id = ?, loser_team_id = ?, "
            "winner_score = ?, loser_score = ? WHERE id = ?",
            (new_winner_id, new_loser_id, wscore, lscore, result["id"]),
        )
        after_version = _bump_version(conn)
        conn.execute(
            "INSERT INTO corrections(match_id, old_winner_team_id, old_loser_team_id, "
            "new_winner_team_id, new_loser_team_id, old_winner_score, old_loser_score, "
            "new_winner_score, new_loser_score, before_version, after_version, note, created_at)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (match_id, result["winner_team_id"], result["loser_team_id"],
             new_winner_id, new_loser_id, result["winner_score"], result["loser_score"],
             wscore, lscore, before_version, after_version, note, ts),
        )
        correction_id = conn.execute(
            "SELECT last_insert_rowid()"
        ).fetchone()[0]

    teams = _team_map(conn)
    return {
        "applied": True,
        "correction_id": correction_id,
        "match_id": match_id,
        "before_version": before_version,
        "after_version": after_version,
        "updated_result": {
            "winner": _team_brief(teams, new_winner_id),
            "loser": _team_brief(teams, new_loser_id),
            "winner_score": wscore,
            "loser_score": lscore,
        },
        "downstream_changes": preview["downstream_changes"],
        "reason": "原场成绩已更正；未出结果的下游槽位按新签表实时换队，已冻结的成绩不动",
    }


def list_corrections(conn: sqlite3.Connection) -> dict[str, Any]:
    """更正审计记录，重启后仍可查（要求4）。"""
    teams = _team_map(conn)
    rows = conn.execute("SELECT * FROM corrections ORDER BY id").fetchall()
    items = []
    for r in rows:
        items.append({
            "id": r["id"],
            "match_id": r["match_id"],
            "old": {
                "winner": _team_brief(teams, r["old_winner_team_id"]),
                "loser": _team_brief(teams, r["old_loser_team_id"]),
                "winner_score": r["old_winner_score"],
                "loser_score": r["old_loser_score"],
            },
            "new": {
                "winner": _team_brief(teams, r["new_winner_team_id"]),
                "loser": _team_brief(teams, r["new_loser_team_id"]),
                "winner_score": r["new_winner_score"],
                "loser_score": r["new_loser_score"],
            },
            "before_version": r["before_version"],
            "after_version": r["after_version"],
            "note": r["note"],
            "created_at": r["created_at"],
        })
    return {"bracket_version": get_version(conn), "corrections": items}


# ---------------------------------------------------------------------------
# 空位规则（要求1）
# ---------------------------------------------------------------------------

def list_available_byes(conn: sqlite3.Connection) -> dict[str, Any]:
    """列出当前可生效的空位及来源。"""
    available = []
    consumed = []
    teams = _team_map(conn)
    for r in conn.execute("SELECT * FROM matches ORDER BY ord"):
        for slot, raw in (("a", r["slot_a"]), ("b", r["slot_b"])):
            src = json.loads(raw)
            if src.get("type") != "empty":
                continue
            ev = _bye_event(conn, r["id"], slot)
            other = "b" if slot == "a" else "a"
            other_resolved = resolve_slot(conn, r["id"], other, teams)
            item = {
                "match_id": r["id"],
                "empty_slot": slot,
                "other_slot": other,
                "other_team": other_resolved["team"],
                "other_slot_state": other_resolved["state"],
            }
            if ev is not None:
                item.update({
                    "consumed": True,
                    "bye_event_id": ev["id"],
                    "source_team": _team_brief(teams, ev["source_team_id"]),
                    "created_at": ev["created_at"],
                })
                consumed.append(item)
            else:
                item["consumed"] = False
                available.append(item)
    return {
        "bracket_version": get_version(conn),
        "available": available,
        "consumed": consumed,
        "rule": "每个空位只生效一次：生效后同槽对手不战晋级（胜者身份），败者身份为空",
    }


def apply_bye(conn: sqlite3.Connection, match_id: str) -> dict[str, Any]:
    """让指定比赛的空位规则生效一次；重复调用幂等返回既有记录。"""
    _get_match(conn, match_id)
    with write_tx(conn):
        teams = _team_map(conn)
        empty_slot = None
        source_team_id = None
        for slot, other in (("a", "b"), ("b", "a")):
            src = json.loads(
                _get_match(conn, match_id)["slot_a"] if slot == "a"
                else _get_match(conn, match_id)["slot_b"]
            )
            if src.get("type") == "empty":
                other_resolved = resolve_slot(conn, match_id, other, teams)
                if other_resolved["state"] != "resolved":
                    raise ServiceError(
                        "BYE_NOT_READY",
                        f"对手槽 {other} 身份尚未确定，空位规则暂不能生效", 409,
                        {"other_slot_state": other_resolved["state"]},
                    )
                empty_slot = slot
                source_team_id = other_resolved["team"]["id"]
                break
        if empty_slot is None:
            raise ServiceError("NO_EMPTY_SLOT", "该场没有预设空位，无需轮空", 409)

        existing = _bye_event(conn, match_id, empty_slot)
        if existing is not None:
            return {
                "replayed": True,
                "reason": "该空位已生效过，规则只生效一次，返回既有记录",
                "bye_event": {
                    "id": existing["id"],
                    "match_id": match_id,
                    "empty_slot": empty_slot,
                    "source_team": _team_brief(teams, existing["source_team_id"]),
                    "created_at": existing["created_at"],
                },
                "bracket_version": get_version(conn),
            }

        ts = now_iso()
        cur = conn.execute(
            "INSERT INTO bye_events(match_id, slot, source_team_id, created_at) "
            "VALUES (?,?,?,?)",
            (match_id, empty_slot, source_team_id, ts),
        )
        conn.execute("UPDATE matches SET is_bye = 1 WHERE id = ?", (match_id,))
        version = _bump_version(conn)
        event_id = cur.lastrowid

    return {
        "replayed": False,
        "reason": "空位规则已生效：对手不战晋级，败者身份为空",
        "bye_event": {
            "id": event_id,
            "match_id": match_id,
            "empty_slot": empty_slot,
            "source_team": _team_brief(_team_map(conn), source_team_id),
            "created_at": ts,
        },
        "bracket_version": version,
    }


# ---------------------------------------------------------------------------
# 完整快照（重启核对用，要求4）
# ---------------------------------------------------------------------------

def bracket_snapshot(conn: sqlite3.Connection) -> dict[str, Any]:
    return {
        "bracket_version": get_version(conn),
        "teams": list_teams(conn),
        "matches": list_matches(conn)["matches"],
        "corrections": list_corrections(conn)["corrections"],
        "byes": list_available_byes(conn),
        "withdrawn_results": [
            {
                "id": r["id"],
                "match_id": r["match_id"],
                "winner_team_id": r["winner_team_id"],
                "loser_team_id": r["loser_team_id"],
                "created_at": r["created_at"],
                "withdrawn_at": r["withdrawn_at"],
            }
            for r in conn.execute(
                "SELECT * FROM results WHERE is_active = 0 ORDER BY id"
            ).fetchall()
        ],
    }
