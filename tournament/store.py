"""签表与成绩存储层。

所有状态都在 SQLite 中, 进程重启不丢; 写操作在进程内串行并配合
BEGIN IMMEDIATE, 更正时用 bracket_version 做乐观并发控制。
"""

from __future__ import annotations

import json
import sqlite3
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path


class TournamentError(Exception):
    """带机器可读 code 和 HTTP 状态码的业务错误。"""

    def __init__(self, code: str, message: str, status: int = 400, details=None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status
        self.details = details or {}

    def to_dict(self):
        body = {"error": self.code, "message": self.message}
        body.update(self.details)
        return body


SCHEMA = """
CREATE TABLE IF NOT EXISTS tournaments (
    id              TEXT PRIMARY KEY,
    name            TEXT NOT NULL,
    bracket_version INTEGER NOT NULL DEFAULT 0,
    created_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS matches (
    tournament_id TEXT NOT NULL,
    match_key     TEXT NOT NULL,
    round         INTEGER NOT NULL,
    slot_a        TEXT NOT NULL,
    slot_b        TEXT NOT NULL,
    PRIMARY KEY (tournament_id, match_key),
    FOREIGN KEY (tournament_id) REFERENCES tournaments(id)
);

CREATE TABLE IF NOT EXISTS results (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    tournament_id  TEXT NOT NULL,
    match_key      TEXT NOT NULL,
    team_a         TEXT,
    team_b         TEXT,
    score_a        INTEGER,
    score_b        INTEGER,
    kind           TEXT NOT NULL,      -- played | bye
    status         TEXT NOT NULL,      -- active | retracted | superseded
    created_at     TEXT NOT NULL,
    retracted_at   TEXT,
    superseded_by  INTEGER,
    FOREIGN KEY (tournament_id) REFERENCES tournaments(id)
);

CREATE UNIQUE INDEX IF NOT EXISTS one_active_result
    ON results(tournament_id, match_key) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS corrections (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    tournament_id TEXT NOT NULL,
    match_key     TEXT NOT NULL,
    from_version  INTEGER NOT NULL,
    to_version    INTEGER NOT NULL,
    old_result_id INTEGER,
    new_result_id INTEGER,
    old_teams     TEXT NOT NULL,
    new_teams     TEXT NOT NULL,
    old_score     TEXT NOT NULL,
    new_score     TEXT NOT NULL,
    downstream    TEXT NOT NULL,
    created_at    TEXT NOT NULL,
    FOREIGN KEY (tournament_id) REFERENCES tournaments(id)
);

CREATE TABLE IF NOT EXISTS byes (
    tournament_id TEXT NOT NULL,
    match_key     TEXT NOT NULL,
    team          TEXT NOT NULL,
    rule          TEXT NOT NULL,
    created_at    TEXT NOT NULL,
    PRIMARY KEY (tournament_id, match_key),
    FOREIGN KEY (tournament_id) REFERENCES tournaments(id)
);
"""

ROUNDS = {"sf1": 1, "sf2": 1, "final": 2, "placement": 2}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def _dumps(value) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True)


def _loads(raw: str):
    return json.loads(raw)


def _team_source(team):
    if team is None:
        return {"type": "empty"}
    return {"type": "team", "team": team}


class Store:
    def __init__(self, db_path):
        if str(db_path) == ":memory:":
            # 每次 _connect 都会拿到独立的 :memory: 库, 这里落到临时文件保证共享
            import tempfile

            handle = tempfile.NamedTemporaryFile(suffix=".sqlite3", delete=False)
            handle.close()
            db_path = handle.name
        self.db_path = str(db_path)
        self._lock = threading.Lock()
        Path(self.db_path).parent.mkdir(parents=True, exist_ok=True)
        conn = self._connect()
        try:
            conn.executescript(SCHEMA)
        finally:
            conn.close()

    # ------------------------------------------------------------------ 连接
    def _connect(self):
        conn = sqlite3.connect(self.db_path, timeout=10.0, isolation_level=None)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA busy_timeout = 10000")
        return conn

    @contextmanager
    def _write(self):
        with self._lock:
            conn = self._connect()
            try:
                conn.execute("BEGIN IMMEDIATE")
                try:
                    yield conn
                    conn.execute("COMMIT")
                except Exception:
                    try:
                        conn.execute("ROLLBACK")
                    except sqlite3.Error:
                        pass
                    raise
            finally:
                conn.close()

    @contextmanager
    def _read(self):
        conn = self._connect()
        try:
            yield conn
        finally:
            conn.close()

    # ------------------------------------------------------------------ 基础读取
    @staticmethod
    def _bump(conn, tid: str):
        conn.execute(
            "UPDATE tournaments SET bracket_version = bracket_version + 1 WHERE id = ?",
            (tid,),
        )
        row = conn.execute(
            "SELECT bracket_version FROM tournaments WHERE id = ?", (tid,)
        ).fetchone()
        return row["bracket_version"]

    @staticmethod
    def _version(conn, tid: str) -> int:
        row = conn.execute(
            "SELECT bracket_version FROM tournaments WHERE id = ?", (tid,)
        ).fetchone()
        if row is None:
            raise TournamentError("tournament_not_found", "赛事不存在", 404)
        return row["bracket_version"]

    @staticmethod
    def _load_matches(conn, tid: str):
        rows = conn.execute(
            "SELECT match_key, round, slot_a, slot_b FROM matches "
            "WHERE tournament_id = ? ORDER BY round, match_key",
            (tid,),
        ).fetchall()
        if not rows:
            raise TournamentError("tournament_not_found", "赛事不存在", 404)
        return [
            {
                "key": r["match_key"],
                "round": r["round"],
                "slot_a": _loads(r["slot_a"]),
                "slot_b": _loads(r["slot_b"]),
            }
            for r in rows
        ]

    @staticmethod
    def _active_results(conn, tid: str):
        rows = conn.execute(
            "SELECT * FROM results WHERE tournament_id = ? AND status = 'active'",
            (tid,),
        ).fetchall()
        return {r["match_key"]: dict(r) for r in rows}

    # ------------------------------------------------------------------ 签表解析
    @staticmethod
    def _resolve_slot(source, participants):
        if source["type"] == "team":
            return {
                "team": source["team"],
                "state": "known",
                "origin": {"type": "preset_team", "team": source["team"]},
            }
        if source["type"] == "empty":
            return {"team": None, "state": "empty", "origin": {"type": "preset_empty"}}

        prev = participants[source["match"]]
        prev_key = source["match"]
        if prev["resolution"] == "pending":
            return {
                "team": None,
                "state": "waiting",
                "origin": {"type": source["type"], "match": prev_key},
            }
        team = prev["winner"] if source["type"] == "winner" else prev["loser"]
        if team is None:
            return {
                "team": None,
                "state": "empty",
                "origin": {"type": source["type"], "match": prev_key, "resolved": "none"},
            }
        if prev["result_kind"] == "bye" and source["type"] == "winner":
            return {
                "team": team,
                "state": "known",
                "origin": {
                    "type": "bye",
                    "match": prev_key,
                    "rule": "single_team_advance",
                    "team": team,
                    "bye_match": prev_key,
                },
            }
        return {
            "team": team,
            "state": "known",
            "origin": {
                "type": source["type"],
                "match": prev_key,
                "result_id": prev["result_id"],
            },
        }

    def _participants(self, conn, tid: str, overrides=None):
        """解析每场两侧身份。overrides: match_key -> result dict 或 None(移除)。"""
        matches = self._load_matches(conn, tid)
        results = self._active_results(conn, tid)
        for key, value in (overrides or {}).items():
            if value is None:
                results.pop(key, None)
            else:
                results[key] = value

        participants = {}
        for match in matches:
            key = match["key"]
            a = self._resolve_slot(match["slot_a"], participants)
            b = self._resolve_slot(match["slot_b"], participants)

            result = results.get(key)
            winner = loser = None
            result_kind = None
            result_id = None
            if result:
                result_kind = result["kind"]
                result_id = result["id"]
                if result["kind"] == "bye":
                    winner, loser = result["team_a"], None
                else:
                    if result["score_a"] > result["score_b"]:
                        winner, loser = result["team_a"], result["team_b"]
                    else:
                        winner, loser = result["team_b"], result["team_a"]
                resolution = "resolved"
            elif a["state"] == "empty" and b["state"] == "empty":
                resolution = "void"
            else:
                resolution = "pending"

            participants[key] = {
                "key": key,
                "round": match["round"],
                "slots": {"a": a, "b": b},
                "teams": [a["team"], b["team"]],
                "resolution": resolution,
                "winner": winner,
                "loser": loser,
                "result_kind": result_kind,
                "result_id": result_id,
                "result": result,
            }
        return participants

    @staticmethod
    def _status_of(entry):
        if entry["result"] is not None:
            return "recorded", {"reason": "already_recorded", "result_id": entry["result_id"]}
        waiting = [side for side in ("a", "b") if entry["slots"][side]["state"] == "waiting"]
        if waiting:
            deps = sorted(
                entry["slots"][side]["origin"]["match"] for side in waiting
            )
            return "waiting", {"reason": "previous_round_pending", "waiting_on": deps}
        if all(entry["slots"][side]["state"] == "known" for side in ("a", "b")):
            return "playable", {"reason": "both_teams_known"}
        return "waiting", {
            "reason": "empty_slot",
            "detail": "空位尚未产生对阵, 该场不会自动开赛",
        }

    def _apply_byes(self, conn, tid: str) -> int:
        """单队+空位 → 自动晋级. 每个空位规则只落一条记录, 可重复调用。"""
        applied = 0
        while True:
            participants = self._participants(conn, tid)
            created = False
            for key in sorted(participants, key=lambda k: participants[k]["round"]):
                entry = participants[key]
                if entry["result"] is not None:
                    continue
                states = [entry["slots"]["a"]["state"], entry["slots"]["b"]["state"]]
                if states.count("known") != 1 or states.count("empty") != 1:
                    continue
                empty = entry["slots"]["a"] if entry["slots"]["a"]["state"] == "empty" else entry["slots"]["b"]
                if empty["origin"]["type"] != "preset_empty":
                    # 只有预设空位触发晋级; 由前序场次传播出的空位不自动判胜
                    continue
                known = entry["slots"]["a"] if entry["slots"]["a"]["state"] == "known" else entry["slots"]["b"]
                used = conn.execute(
                    "SELECT 1 FROM byes WHERE tournament_id = ? AND match_key = ?",
                    (tid, key),
                ).fetchone()
                if used:
                    # 规则每个空位只生效一次, 撤回后不自动重放
                    continue
                conn.execute(
                    "INSERT OR IGNORE INTO results "
                    "(tournament_id, match_key, team_a, team_b, score_a, score_b, kind, status, created_at) "
                    "VALUES (?, ?, ?, NULL, NULL, NULL, 'bye', 'active', ?)",
                    (tid, key, known["team"], _now()),
                )
                changed = conn.execute("SELECT changes()").fetchone()[0]
                if changed:
                    conn.execute(
                        "INSERT OR IGNORE INTO byes "
                        "(tournament_id, match_key, team, rule, created_at) VALUES (?, ?, ?, ?, ?)",
                        (tid, key, known["team"], "single_team_advance", _now()),
                    )
                    applied += 1
                    created = True
                    break
            if not created:
                break
        if applied:
            self._bump(conn, tid)
        return applied

    # ------------------------------------------------------------------ 创建
    def create_tournament(self, name: str, teams, preset=None):
        """teams 长度 4, 允许 None 表示预设空位。

        默认签表: sf1 = teams[0] vs teams[1], sf2 = teams[2] vs teams[3];
        final 由两场半决赛胜者, placement(名次场) 由两场败者。
        preset 可覆盖 slot, 形如 {"sf1": ["甲", null], ...}。
        """
        if not isinstance(name, str) or not name.strip():
            raise TournamentError("invalid_name", "赛事名称不能为空")
        if not isinstance(teams, (list, tuple)) or len(teams) != 4:
            raise TournamentError("invalid_teams", "四队赛程需要恰好 4 个队名(可为 null 空位)")
        teams = list(teams)
        for team in teams:
            if team is not None and (not isinstance(team, str) or not team.strip()):
                raise TournamentError("invalid_teams", "队名必须是非空字符串或 null")

        if preset:
            slot_map = {}
            for key, default in (("sf1", [teams[0], teams[1]]), ("sf2", [teams[2], teams[3]])):
                value = preset.get(key, default)
                if not isinstance(value, (list, tuple)) or len(value) != 2:
                    raise TournamentError(
                        "invalid_preset", f"{key} 需要恰好两个槽位(队名或 null)"
                    )
                for team in value:
                    if team is not None and (not isinstance(team, str) or not team.strip()):
                        raise TournamentError("invalid_preset", "预设槽位必须是队名或 null")
                slot_map[key] = list(value)
        else:
            slot_map = {"sf1": [teams[0], teams[1]], "sf2": [teams[2], teams[3]]}

        tid = uuid.uuid4().hex
        now = _now()
        with self._write() as conn:
            conn.execute(
                "INSERT INTO tournaments (id, name, bracket_version, created_at) VALUES (?, ?, 0, ?)",
                (tid, name.strip(), now),
            )
            slots = {
                "sf1": (_team_source(slot_map["sf1"][0]), _team_source(slot_map["sf1"][1])),
                "sf2": (_team_source(slot_map["sf2"][0]), _team_source(slot_map["sf2"][1])),
                "final": (
                    {"type": "winner", "match": "sf1"},
                    {"type": "winner", "match": "sf2"},
                ),
                "placement": (
                    {"type": "loser", "match": "sf1"},
                    {"type": "loser", "match": "sf2"},
                ),
            }
            for key, (slot_a, slot_b) in slots.items():
                conn.execute(
                    "INSERT INTO matches (tournament_id, match_key, round, slot_a, slot_b) "
                    "VALUES (?, ?, ?, ?, ?)",
                    (tid, key, ROUNDS[key], _dumps(slot_a), _dumps(slot_b)),
                )
            self._apply_byes(conn, tid)
        return self.get_bracket(tid)

    # ------------------------------------------------------------------ 查询
    def get_bracket(self, tid: str):
        with self._read() as conn:
            row = conn.execute(
                "SELECT * FROM tournaments WHERE id = ?", (tid,)
            ).fetchone()
            if row is None:
                raise TournamentError("tournament_not_found", "赛事不存在", 404)
            participants = self._participants(conn, tid)
            matches = []
            for entry in sorted(participants.values(), key=lambda e: (e["round"], e["key"])):
                status, detail = self._status_of(entry)
                matches.append(
                    {
                        "match": entry["key"],
                        "round": entry["round"],
                        "slots": entry["slots"],
                        "teams": entry["teams"],
                        "status": status,
                        "status_detail": detail,
                        "winner": entry["winner"],
                        "result": self._result_view(entry["result"]),
                    }
                )
            return {
                "tournament_id": row["id"],
                "name": row["name"],
                "bracket_version": row["bracket_version"],
                "matches": matches,
            }

    def get_match(self, tid: str, match_key: str):
        with self._read() as conn:
            participants = self._participants(conn, tid)
            entry = participants.get(match_key)
            if entry is None:
                raise TournamentError("match_not_found", f"场次 {match_key} 不存在", 404)
            status, detail = self._status_of(entry)
            return {
                "tournament_id": tid,
                "match": match_key,
                "round": entry["round"],
                "slots": entry["slots"],
                "teams": entry["teams"],
                "status": status,
                "status_detail": detail,
                "winner": entry["winner"],
                "result": self._result_view(entry["result"]),
            }

    @staticmethod
    def _result_view(result):
        if not result:
            return None
        return {
            "result_id": result["id"],
            "match": result["match_key"],
            "kind": result["kind"],
            "status": result["status"],
            "teams": [result["team_a"], result["team_b"]],
            "team_a": result["team_a"],
            "team_b": result["team_b"],
            "score_a": result["score_a"],
            "score_b": result["score_b"],
            "created_at": result["created_at"],
        }

    def list_results(self, tid: str):
        with self._read() as conn:
            self._version(conn, tid)
            rows = conn.execute(
                "SELECT * FROM results WHERE tournament_id = ? ORDER BY id", (tid,)
            ).fetchall()
            return [self._result_view(dict(r)) for r in rows]

    def list_corrections(self, tid: str):
        with self._read() as conn:
            self._version(conn, tid)
            rows = conn.execute(
                "SELECT * FROM corrections WHERE tournament_id = ? ORDER BY id", (tid,)
            ).fetchall()
            return [
                {
                    "correction_id": r["id"],
                    "match": r["match_key"],
                    "from_version": r["from_version"],
                    "to_version": r["to_version"],
                    "old_result_id": r["old_result_id"],
                    "new_result_id": r["new_result_id"],
                    "old_teams": _loads(r["old_teams"]),
                    "new_teams": _loads(r["new_teams"]),
                    "old_score": _loads(r["old_score"]),
                    "new_score": _loads(r["new_score"]),
                    "downstream": _loads(r["downstream"]),
                    "created_at": r["created_at"],
                }
                for r in rows
            ]

    # ------------------------------------------------------------------ 录入与更正
    @staticmethod
    def _validate_score(score_a, score_b):
        for label, value in (("score_a", score_a), ("score_b", score_b)):
            if not isinstance(value, int) or isinstance(value, bool) or value < 0:
                raise TournamentError("invalid_score", f"{label} 必须是非负整数")
        if score_a == score_b:
            raise TournamentError(
                "invalid_score", "淘汰赛不能以平局结束, 胜者必须唯一"
            )

    @staticmethod
    def _identity(result):
        if result is None:
            return None
        return (
            result["team_a"],
            result["team_b"],
            result["score_a"],
            result["score_b"],
            result["kind"],
        )

    def report_result(self, tid: str, match_key: str, score_a, score_b,
                      expected_team_a=None, expected_team_b=None):
        """录入比分。同内容重复发送幂等, 只保留一份记录。

        expected_team_a/b 由录入方给出时, 会与签表当前身份核对, 不一致返回
        team_identity_mismatch, 防止把比分记到已经换过的队伍上。
        """
        self._validate_score(score_a, score_b)
        with self._write() as conn:
            participants = self._participants(conn, tid)
            entry = participants.get(match_key)
            if entry is None:
                raise TournamentError("match_not_found", f"场次 {match_key} 不存在", 404)

            existing = entry["result"]
            if existing is not None:
                if existing["kind"] == "bye":
                    raise TournamentError(
                        "match_is_bye",
                        "该场由空位规则自动晋级, 无需录入比分",
                        409,
                        {"match": match_key, "result": self._result_view(existing)},
                    )
                team_a, team_b = entry["teams"]
                wanted = (team_a, team_b, score_a, score_b, "played")
                if self._identity(existing) == wanted:
                    return {
                        "duplicate": True,
                        "match": match_key,
                        "bracket_version": self._version(conn, tid),
                        "result": self._result_view(existing),
                    }
                raise TournamentError(
                    "result_already_recorded",
                    "该场已有结果且与本次不同; 请使用更正接口而不是重复上报",
                    409,
                    {"match": match_key, "result": self._result_view(existing)},
                )

            status, detail = self._status_of(entry)
            if status == "waiting":
                raise TournamentError(
                    "match_not_ready",
                    "该场还不能开赛, 队伍尚未确定",
                    409,
                    {"match": match_key, "status": status, "status_detail": detail},
                )

            team_a, team_b = entry["teams"]
            for expected, actual, side in (
                (expected_team_a, team_a, "a"),
                (expected_team_b, team_b, "b"),
            ):
                if expected is not None and expected != actual:
                    raise TournamentError(
                        "team_identity_mismatch",
                        "录入方给出的队伍与签表当前身份不一致, 请刷新签表",
                        409,
                        {
                            "match": match_key,
                            "side": side,
                            "expected": expected,
                            "current": actual,
                            "teams": [team_a, team_b],
                        },
                    )
            cursor = conn.execute(
                "INSERT INTO results "
                "(tournament_id, match_key, team_a, team_b, score_a, score_b, kind, status, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?, 'played', 'active', ?)",
                (tid, match_key, team_a, team_b, score_a, score_b, _now()),
            )
            result_id = cursor.lastrowid
            self._bump(conn, tid)
            self._apply_byes(conn, tid)
            version = self._version(conn, tid)
            return {
                "duplicate": False,
                "match": match_key,
                "bracket_version": version,
                "result": self._result_view(
                    dict(
                        conn.execute(
                            "SELECT * FROM results WHERE id = ?", (result_id,)
                        ).fetchone()
                    )
                ),
            }

    def retract_result(self, tid: str, match_key: str, result_id=None):
        """撤回某场当前生效的结果, 保留历史。

        若下游场次已基于该结果录入成绩, 先拒绝并列出需要撤回的下游结果。
        """
        with self._write() as conn:
            participants = self._participants(conn, tid)
            row = conn.execute(
                "SELECT * FROM results WHERE tournament_id = ? AND match_key = ? "
                "AND status = 'active'",
                (tid, match_key),
            ).fetchone()
            if row is None:
                raise TournamentError(
                    "no_active_result", f"场次 {match_key} 没有可撤回的结果", 409
                )
            if row["kind"] == "bye":
                raise TournamentError(
                    "match_is_bye",
                    "空位自动晋级记录不通过撤回接口处理, 该规则只生效一次",
                    409,
                )
            if result_id is not None and row["id"] != result_id:
                raise TournamentError(
                    "stale_result",
                    "要撤回的结果已不是当前生效版本, 请刷新签表",
                    409,
                    {"active_result_id": row["id"]},
                )

            # 撤回后若这两队不再出现在下游对阵里, 下游已录的结果就失去依据
            after = self._participants(conn, tid, overrides={match_key: None})
            locked = []
            for other in participants.values():
                if other["key"] == match_key or other["result"] is None:
                    continue
                if participants[other["key"]]["result"]["kind"] == "bye":
                    continue
                after_teams = after[other["key"]]["teams"]
                if set(t for t in participants[other["key"]]["teams"] if t) - set(
                    t for t in after_teams if t
                ):
                    locked.append(
                        {"match": other["key"], "result_id": other["result_id"]}
                    )
            if locked:
                raise TournamentError(
                    "downstream_results_locked",
                    "后续场次已有结果, 需先撤回这些结果才能撤回本场",
                    409,
                    {"match": match_key, "locked_results": locked},
                )

            conn.execute(
                "UPDATE results SET status = 'retracted', retracted_at = ? WHERE id = ?",
                (_now(), row["id"]),
            )
            version = self._bump(conn, tid)
            return {
                "match": match_key,
                "retracted_result_id": row["id"],
                "bracket_version": version,
                "result": self._result_view(dict(row)),
            }

    def _correction_plan(self, conn, tid, match_key, score_a, score_b):
        participants = self._participants(conn, tid)
        entry = participants.get(match_key)
        if entry is None:
            raise TournamentError("match_not_found", f"场次 {match_key} 不存在", 404)
        current = entry["result"]
        if current is None:
            raise TournamentError(
                "no_active_result", f"场次 {match_key} 没有可更正的结果", 409
            )
        if current["kind"] == "bye":
            raise TournamentError(
                "match_is_bye", "空位自动晋级记录不通过比分更正", 409
            )

        # 更正只改比分; 场上两队身份在录入时已核对并落库, 不随更正改变
        old_a, old_b = current["team_a"], current["team_b"]
        new_a, new_b = old_a, old_b
        self._validate_score(score_a, score_b)

        override = dict(current)
        override.update(
            team_a=new_a,
            team_b=new_b,
            score_a=score_a,
            score_b=score_b,
            kind="played",
        )
        after = self._participants(conn, tid, overrides={match_key: override})

        downstream = []
        for other in sorted(after.values(), key=lambda e: (e["round"], e["key"])):
            if other["key"] == match_key:
                continue
            before = participants[other["key"]]
            if before["teams"] == other["teams"]:
                continue
            item = {
                "match": other["key"],
                "round": other["round"],
                "old_teams": before["teams"],
                "new_teams": other["teams"],
                "old_slots": before["slots"],
                "new_slots": other["slots"],
                "has_result": before["result"] is not None,
                "result_id": before["result_id"],
            }
            downstream.append(item)

        locked = [item for item in downstream if item["has_result"]]
        new_winner = new_a if score_a > score_b else new_b
        old_winner = (
            old_a if current["score_a"] > current["score_b"] else old_b
        )
        return {
            "tournament_id": tid,
            "match": match_key,
            "bracket_version": self._version(conn, tid),
            "old_result_id": current["id"],
            "old_teams": [old_a, old_b],
            "new_teams": [new_a, new_b],
            "old_score": {"a": current["score_a"], "b": current["score_b"]},
            "new_score": {"a": score_a, "b": score_b},
            "old_winner": old_winner,
            "new_winner": new_winner,
            "downstream": downstream,
            "blocked": bool(locked),
            "locked_results": [
                {"match": item["match"], "result_id": item["result_id"]}
                for item in locked
            ],
        }

    def plan_correction(self, tid, match_key, score_a, score_b):
        """只读预演: 列出后续哪些场会换队, 以及哪些结果需先撤回。"""
        with self._read() as conn:
            return self._correction_plan(conn, tid, match_key, score_a, score_b)

    def correct_result(self, tid, match_key, score_a, score_b,
                       expected_version=None, old_result_id=None):
        # 更正必须带上基于哪份签表/哪条结果, 否则无法识别并发覆盖
        if expected_version is None and old_result_id is None:
            raise TournamentError(
                "missing_concurrency_guard",
                "更正需要提供 bracket_version 或 old_result_id, 以确认基于哪份签表",
                400,
            )
        with self._write() as conn:
            plan = self._correction_plan(
                conn, tid, match_key, score_a, score_b
            )
            current_version = plan["bracket_version"]
            if expected_version is not None and expected_version != current_version:
                raise TournamentError(
                    "bracket_version_conflict",
                    "签表已被其他操作更新, 本次更正基于旧签表, 请重新预览",
                    409,
                    {
                        "expected_version": expected_version,
                        "current_version": current_version,
                    },
                )
            if old_result_id is not None and old_result_id != plan["old_result_id"]:
                raise TournamentError(
                    "stale_result", "要更正的结果已失效, 请刷新签表", 409,
                    {"active_result_id": plan["old_result_id"]},
                )
            if plan["blocked"]:
                raise TournamentError(
                    "downstream_results_locked",
                    "后续场次已有结果, 需先人工撤回这些结果才能更新签表",
                    409,
                    {
                        "match": match_key,
                        "locked_results": plan["locked_results"],
                        "downstream": plan["downstream"],
                    },
                )

            conn.execute(
                "UPDATE results SET status = 'superseded' WHERE id = ?",
                (plan["old_result_id"],),
            )
            cursor = conn.execute(
                "INSERT INTO results "
                "(tournament_id, match_key, team_a, team_b, score_a, score_b, kind, status, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?, 'played', 'active', ?)",
                (
                    tid,
                    match_key,
                    plan["new_teams"][0],
                    plan["new_teams"][1],
                    score_a,
                    score_b,
                    _now(),
                ),
            )
            new_id = cursor.lastrowid
            conn.execute(
                "UPDATE results SET superseded_by = ? WHERE id = ?",
                (new_id, plan["old_result_id"]),
            )
            version = self._bump(conn, tid)
            self._apply_byes(conn, tid)
            version = self._version(conn, tid)
            conn.execute(
                "INSERT INTO corrections "
                "(tournament_id, match_key, from_version, to_version, old_result_id, "
                "new_result_id, old_teams, new_teams, old_score, new_score, downstream, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    tid,
                    match_key,
                    current_version,
                    version,
                    plan["old_result_id"],
                    new_id,
                    _dumps(plan["old_teams"]),
                    _dumps(plan["new_teams"]),
                    _dumps(plan["old_score"]),
                    _dumps(plan["new_score"]),
                    _dumps(plan["downstream"]),
                    _now(),
                ),
            )
            correction_id = conn.execute(
                "SELECT last_insert_rowid()"
            ).fetchone()[0]
            return {
                "correction_id": correction_id,
                "match": match_key,
                "bracket_version": version,
                "old_result_id": plan["old_result_id"],
                "new_result_id": new_id,
                "downstream": plan["downstream"],
                "result": self._result_view(
                    dict(
                        conn.execute(
                            "SELECT * FROM results WHERE id = ?", (new_id,)
                        ).fetchone()
                    )
                ),
            }

    def list_byes(self, tid: str):
        with self._read() as conn:
            self._version(conn, tid)
            rows = conn.execute(
                "SELECT * FROM byes WHERE tournament_id = ? ORDER BY match_key", (tid,)
            ).fetchall()
            return [
                {
                    "match": r["match_key"],
                    "team": r["team"],
                    "rule": r["rule"],
                    "created_at": r["created_at"],
                }
                for r in rows
            ]
