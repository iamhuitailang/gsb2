"""补录记录的持久化与状态机。

领域模型
--------
一个小样(sample)有一条"原始称重"记录(original), 之后可以有若干条"补录"
(supplement)记录。补录必须用 ``orig_record_id`` 引用它要修订的那条记录(直接父
记录), 并用 ``chain_root_id`` 指向链首的原始称重, 以便把同一份称重的历次修订
归成一条可追溯的历史。

每个小样在任一时刻最多只有一条 ``confirmed`` 记录, 它就是当前有效值; 之前生效
的记录保持 ``superseded`` 状态留档, 公开查询的历史由这些记录组成。

状态迁移(全部在写事务内用条件 UPDATE 做 CAS, 因此多进程/多线程下也成立)::

    pending   --confirm--> confirmed
    pending   --withdraw-> withdrawn
    pending   --reject---> rejected          (确认时链已失效)
    pending   --seal-----> sealed            (封存, 待确认项不再可操作)
    confirmed --supersede> superseded        (同一小样产生新的有效记录时)

公开查询(``get_sample_public``)只返回 ``confirmed``/``superseded`` 记录, 因此
被撤回、被驳回、仍待确认的值都不会泄漏; 待确认的数量等信息只在完整的内部视图
(``get_sample_full``)里出现。
"""

from __future__ import annotations

import json
import os
import sqlite3
import tempfile
import threading
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Iterable

SCHEMA = """
CREATE TABLE IF NOT EXISTS samples (
    code        TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    matrix      TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL,
    sealed_at   TEXT
);

CREATE TABLE IF NOT EXISTS records (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    sample_code        TEXT NOT NULL REFERENCES samples(code),
    kind               TEXT NOT NULL CHECK (kind IN ('original', 'supplement')),
    status             TEXT NOT NULL CHECK (status IN
                           ('pending', 'confirmed', 'superseded',
                            'withdrawn', 'rejected', 'sealed')),
    orig_record_id     INTEGER REFERENCES records(id),
    chain_root_id      INTEGER REFERENCES records(id),
    value_g            REAL,
    measured_at        TEXT NOT NULL,
    reason             TEXT,
    operator           TEXT NOT NULL,
    note               TEXT,
    resolution         TEXT,
    request_id         TEXT,
    confirm_request_id TEXT,
    created_at         TEXT NOT NULL,
    confirmed_at       TEXT,
    confirmed_by       TEXT,
    superseded_by      INTEGER REFERENCES records(id),
    sealed_at          TEXT
);

CREATE INDEX IF NOT EXISTS idx_records_sample ON records(sample_code, id);
CREATE INDEX IF NOT EXISTS idx_records_orig ON records(orig_record_id, id);
CREATE INDEX IF NOT EXISTS idx_records_root ON records(chain_root_id, id);
CREATE INDEX IF NOT EXISTS idx_records_status ON records(sample_code, status);

CREATE TABLE IF NOT EXISTS requests (
    request_id TEXT PRIMARY KEY,
    action     TEXT NOT NULL,
    record_id  INTEGER NOT NULL,
    result     TEXT NOT NULL,
    created_at TEXT NOT NULL
);
"""

# 状态迁移表: (from_status, action) -> to_status. 所有迁移都在单个写事务内完成,
# 用 ``UPDATE ... WHERE status = from_status`` 的 rowcount 判定是否抢到迁移权。
TRANSITIONS: dict[tuple[str, str], str] = {
    ("pending", "confirm"): "confirmed",
    ("pending", "withdraw"): "withdrawn",
    ("pending", "reject"): "rejected",
    ("pending", "seal"): "sealed",
    ("confirmed", "supersede"): "superseded",
}

PUBLIC_STATUSES = ("confirmed", "superseded")


def _reject_error_message(status: str) -> str:
    return {
        "confirmed": "该补录已被确认, 不能撤回",
        "superseded": "该补录已被新的记录取代, 不能撤回",
        "rejected": "该补录已被驳回, 不能撤回",
        "withdrawn": "该补录已撤回",
        "sealed": "该补录已随小样封存",
    }.get(status, f"记录当前状态为 {status}, 不能撤回")


class StoreError(Exception):
    """带稳定错误码的领域错误, 供 HTTP 层映射状态码。"""

    def __init__(self, code: str, message: str, http_status: int = 409,
                 detail: dict[str, Any] | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.http_status = http_status
        self.detail = detail or {}

    def to_dict(self) -> dict[str, Any]:
        return {"error": self.code, "message": self.message, "detail": self.detail}


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def fmt(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    return dt.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


class Store:
    def __init__(self, db_path: str, clock: Callable[[], datetime] | None = None):
        self.clock = clock or utc_now
        self._tmp_path: str | None = None
        if not db_path or db_path == ":memory:":
            fd, self._tmp_path = tempfile.mkstemp(prefix="weigh-", suffix=".sqlite3")
            os.close(fd)
            db_path = self._tmp_path
        self.db_path = os.path.abspath(db_path)
        os.makedirs(os.path.dirname(self.db_path) or ".", exist_ok=True)
        self._init_lock = threading.Lock()
        self._ready = False
        self._ensure_schema()

    # -- 连接与事务 -----------------------------------------------------
    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path, timeout=30.0,
                               isolation_level=None, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA busy_timeout = 30000")
        conn.execute("PRAGMA foreign_keys = ON")
        return conn

    def _ensure_schema(self) -> None:
        if self._ready:
            return
        with self._init_lock:
            if self._ready:
                return
            conn = self._connect()
            try:
                conn.execute("PRAGMA journal_mode = WAL")
                conn.executescript(SCHEMA)
            finally:
                conn.close()
            self._ready = True

    @contextmanager
    def _write(self) -> Iterable[sqlite3.Connection]:
        """BEGIN IMMEDIATE: 抢写锁后再读, 保证"读-判-写"整体串行。"""
        conn = self._connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            yield conn
            conn.execute("COMMIT")
        except BaseException:
            try:
                conn.execute("ROLLBACK")
            except sqlite3.Error:
                pass
            raise
        finally:
            conn.close()

    @contextmanager
    def _read(self) -> Iterable[sqlite3.Connection]:
        """只读事务: 让一次公开查询里的多条 SELECT 看到同一个快照。"""
        conn = self._connect()
        try:
            conn.execute("BEGIN")
            yield conn
            conn.execute("COMMIT")
        except BaseException:
            try:
                conn.execute("ROLLBACK")
            except sqlite3.Error:
                pass
            raise
        finally:
            conn.close()

    def close(self) -> None:
        if self._tmp_path:
            for suffix in ("", "-wal", "-shm"):
                try:
                    os.unlink(self._tmp_path + suffix)
                except OSError:
                    pass
            self._tmp_path = None

    # -- 事务内工具 -----------------------------------------------------
    def _transition(self, conn: sqlite3.Connection, record_id: int,
                    from_status: str, action: str, **set_fields: Any) -> bool:
        to_status = TRANSITIONS[(from_status, action)]
        fields = {"status": to_status, **set_fields}
        assignments = ", ".join(f"{k} = ?" for k in fields)
        cur = conn.execute(
            f"UPDATE records SET {assignments} WHERE id = ? AND status = ?",
            [*fields.values(), record_id, from_status],
        )
        return cur.rowcount == 1

    def _get_record(self, conn: sqlite3.Connection, record_id: int) -> sqlite3.Row | None:
        return conn.execute("SELECT * FROM records WHERE id = ?", (record_id,)).fetchone()

    def _effective_row(self, conn: sqlite3.Connection, sample_code: str) -> sqlite3.Row | None:
        # 同一小样同一时刻最多一条 confirmed, 由确认逻辑保证。
        return conn.execute(
            "SELECT * FROM records WHERE sample_code = ? AND status = 'confirmed' "
            "ORDER BY id DESC LIMIT 1",
            (sample_code,),
        ).fetchone()

    # -- 样例 -----------------------------------------------------------
    def add_sample(self, code: str, name: str, matrix: str = "") -> dict[str, Any]:
        with self._write() as conn:
            existing = conn.execute("SELECT * FROM samples WHERE code = ?", (code,)).fetchone()
            if existing:
                return self._sample_out(existing, conn)
            conn.execute(
                "INSERT INTO samples(code, name, matrix, created_at) VALUES (?,?,?,?)",
                (code, name, matrix, fmt(self.clock())),
            )
            row = conn.execute("SELECT * FROM samples WHERE code = ?", (code,)).fetchone()
            return self._sample_out(row, conn)

    def _sample_out(self, row: sqlite3.Row, conn: sqlite3.Connection) -> dict[str, Any]:
        eff = self._effective_row(conn, row["code"])
        counts = self._counts(conn, row["code"])
        return {
            "code": row["code"],
            "name": row["name"],
            "matrix": row["matrix"],
            "created_at": row["created_at"],
            "sealed_at": row["sealed_at"],
            "effective_record_id": eff["id"] if eff else None,
            "effective_value_g": eff["value_g"] if eff else None,
            **counts,
        }

    def _counts(self, conn: sqlite3.Connection, sample_code: str) -> dict[str, int]:
        rows = conn.execute(
            "SELECT status, COUNT(*) AS n FROM records WHERE sample_code = ? GROUP BY status",
            (sample_code,),
        ).fetchall()
        counts = {"pending": 0, "confirmed": 0, "superseded": 0,
                  "withdrawn": 0, "rejected": 0, "sealed": 0}
        for r in rows:
            counts[r["status"]] = r["n"]
        return counts

    # -- 称重 -----------------------------------------------------------
    def add_original(self, sample_code: str, value_g: float, measured_at: str,
                     operator: str, note: str = "") -> dict[str, Any]:
        with self._write() as conn:
            sample = conn.execute("SELECT * FROM samples WHERE code = ?",
                                  (sample_code,)).fetchone()
            if not sample:
                raise StoreError("SAMPLE_NOT_FOUND", f"小样 {sample_code} 不存在", 404)
            if sample["sealed_at"]:
                raise StoreError("SAMPLE_SEALED", "该小样已封存, 不能再录入原始称重")
            if conn.execute("SELECT 1 FROM records WHERE sample_code = ? AND kind = 'original'",
                            (sample_code,)).fetchone():
                raise StoreError("ORIGINAL_EXISTS", "该小样已有原始称重, 请用补录修订")
            now = fmt(self.clock())
            cur = conn.execute(
                "INSERT INTO records(sample_code, kind, status, value_g, measured_at,"
                " operator, note, resolution, created_at, confirmed_at, confirmed_by)"
                " VALUES (?, 'original', 'confirmed', ?, ?, ?, ?, '初始称重', ?, ?, ?)",
                (sample_code, value_g, measured_at, operator, note, now, now, operator),
            )
            row = self._get_record(conn, cur.lastrowid)
            return self._record_out(row, conn)

    def propose(self, sample_code: str, orig_record_id: int, value_g: float,
                measured_at: str, reason: str, operator: str,
                request_id: str | None = None, note: str = "") -> dict[str, Any]:
        """登记一条补录候选, 不改变当前有效值。"""
        reason = (reason or "").strip()
        if not reason:
            raise StoreError("REASON_REQUIRED", "补录必须填写更改原因", 400)
        with self._write() as conn:
            sample = conn.execute("SELECT * FROM samples WHERE code = ?",
                                  (sample_code,)).fetchone()
            if not sample:
                raise StoreError("SAMPLE_NOT_FOUND", f"小样 {sample_code} 不存在", 404)
            if sample["sealed_at"]:
                raise StoreError("SAMPLE_SEALED", "该小样已封存, 不能新增补录")
            target = self._get_record(conn, orig_record_id)
            if not target or target["sample_code"] != sample_code:
                raise StoreError("TARGET_NOT_FOUND",
                                 "要修订的记录不存在或不属于该小样", 404)
            if target["kind"] == "supplement":
                if target["status"] != "confirmed":
                    raise StoreError(
                        "TARGET_NOT_ACTIVE",
                        "只能对当前有效的记录发起补录",
                        detail={"target_status": target["status"]},
                    )
                root_id = target["chain_root_id"]
            else:
                # 原始称重只有在仍是有效记录时才可被直接修订。
                current = self._effective_row(conn, sample_code)
                if current and current["id"] != target["id"]:
                    raise StoreError("ROOT_STALE",
                                     "该原始称重已被补录替换, 请对当前记录发起补录")
                if target["status"] != "confirmed":
                    raise StoreError(
                        "TARGET_NOT_ACTIVE",
                        "原始称重不是当前有效记录, 不能直接修订",
                        detail={"target_status": target["status"]},
                    )
                root_id = target["id"]
            now = fmt(self.clock())
            cur = conn.execute(
                "INSERT INTO records(sample_code, kind, status, orig_record_id,"
                " chain_root_id, value_g, measured_at, reason, operator, note,"
                " request_id, created_at)"
                " VALUES (?, 'supplement', 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (sample_code, target["id"], root_id, value_g, measured_at, reason,
                 operator, note, request_id, now),
            )
            row = self._get_record(conn, cur.lastrowid)
            return self._record_out(row, conn)

    # -- 确认 -----------------------------------------------------------
    def confirm(self, record_id: int, operator: str, request_id: str | None = None) -> dict[str, Any]:
        """确认一条待确认补录, 使其成为当前有效记录。

        ``request_id`` 相同的重复调用不会再产生任何记录, 直接返回首次的结果。
        """
        pending_error: StoreError | None = None
        result: dict[str, Any] | None = None
        with self._write() as conn:
            if request_id:
                seen = conn.execute("SELECT * FROM requests WHERE request_id = ?",
                                    (request_id,)).fetchone()
                if seen:
                    if seen["action"] != "confirm":
                        raise StoreError("REQUEST_ID_REUSED",
                                         "该请求编号已用于其它操作", 409,
                                         {"used_for": seen["action"]})
                    if seen["record_id"] != record_id:
                        raise StoreError(
                            "REQUEST_ID_REUSED",
                            "该请求编号已用于确认另一条记录",
                            409,
                            {"used_for": "confirm", "record_id": seen["record_id"]},
                        )
                    payload = json.loads(seen["result"])
                    payload["duplicate"] = True
                    payload["already_applied"] = True
                    return payload

            row = self._get_record(conn, record_id)
            if not row:
                raise StoreError("RECORD_NOT_FOUND", "记录不存在", 404)

            # 已确认: 幂等成功, 不产生任何写操作。
            if row["status"] == "confirmed":
                payload = self._confirmed_payload(conn, row, duplicate=True)
                if request_id:
                    self._remember(conn, request_id, "confirm", record_id, payload)
                return payload
            if row["status"] != "pending":
                raise StoreError(
                    "NOT_PENDING",
                    f"记录当前状态为 {row['status']}, 不能确认",
                    detail={"status": row["status"]},
                )

            sample = conn.execute("SELECT * FROM samples WHERE code = ?",
                                  (row["sample_code"],)).fetchone()
            if sample["sealed_at"]:
                raise StoreError("SAMPLE_SEALED", "该小样已封存, 不能确认待确认项")

            # 链失效: 记下驳回结论, 在事务提交后再把错误抛给调用方,
            # 这样驳回留档不会随异常的回滚而丢失。
            if row["kind"] == "supplement":
                pending_error = self._chain_failure(conn, row)
                if pending_error is not None:
                    self._reject_candidate(conn, record_id, pending_error.message,
                                           pending_error.detail)
            if pending_error is None:
                now = fmt(self.clock())
                ok = self._transition(conn, record_id, "pending", "confirm",
                                      confirmed_at=now, confirm_request_id=request_id,
                                      confirmed_by=operator or row["operator"])
                if not ok:  # 理论上不会发生: 已持有写锁
                    raise StoreError("CONFIRM_CONFLICT",
                                     "该记录已被并发修改, 请刷新后重试")

                # 让同一小样先前的有效记录退位, 保留历史。
                just_superseded: list[dict[str, Any]] = []
                if row["kind"] == "supplement":
                    prev = conn.execute(
                        "SELECT * FROM records WHERE sample_code = ? AND status = 'confirmed'"
                        " AND id != ? ORDER BY id",
                        (row["sample_code"], record_id),
                    ).fetchall()
                    for p in prev:
                        if self._transition(conn, p["id"], "confirmed", "supersede",
                                            superseded_by=record_id,
                                            resolution=f"被记录 {record_id} 取代"):
                            just_superseded.append({
                                "record_id": p["id"], "kind": p["kind"],
                                "value_g": p["value_g"], "measured_at": p["measured_at"],
                                "reason": p["reason"], "superseded_by": record_id,
                            })

                row = self._get_record(conn, record_id)
                result = self._confirmed_payload(conn, row, duplicate=False,
                                                 just_superseded=just_superseded)
                if request_id:
                    self._remember(conn, request_id, "confirm", record_id, result)
        if pending_error is not None:
            raise pending_error
        assert result is not None
        return result

    def _chain_failure(self, conn: sqlite3.Connection, row: sqlite3.Row) -> StoreError | None:
        """判定待确认补录是否仍能生效; 不能生效时返回错误(不抛, 由调用方决定留档)。"""
        target = self._get_record(conn, row["orig_record_id"])
        if not target or target["status"] != "confirmed":
            status = target["status"] if target else "missing"
            return StoreError(
                "CHAIN_STALE",
                "该补录引用的记录已不是当前有效记录, 补录被驳回",
                detail={"orig_record_id": row["orig_record_id"], "orig_status": status},
            )
        current = self._effective_row(conn, row["sample_code"])
        if current and current["id"] != target["id"]:
            return StoreError(
                "SUPERSEDED_BY_RACE",
                "另一个补录已成为当前有效值, 本补录被驳回",
                detail={"effective_record_id": current["id"]},
            )
        return None

    def _reject_candidate(self, conn: sqlite3.Connection, record_id: int,
                          message: str, detail: dict[str, Any]) -> None:
        self._transition(conn, record_id, "pending", "reject",
                         sealed_at=fmt(self.clock()), resolution=message,
                         note=message)

    def _remember(self, conn: sqlite3.Connection, request_id: str, action: str,
                  record_id: int, payload: dict[str, Any]) -> None:
        conn.execute(
            "INSERT OR IGNORE INTO requests(request_id, action, record_id, result, created_at)"
            " VALUES (?,?,?,?,?)",
            (request_id, action, record_id, json.dumps(payload, ensure_ascii=False),
             fmt(self.clock())),
        )

    def _confirmed_payload(self, conn: sqlite3.Connection, row: sqlite3.Row,
                           duplicate: bool,
                           just_superseded: list[dict[str, Any]] | None = None) -> dict[str, Any]:
        effective = self._effective_row(conn, row["sample_code"])
        return {
            "duplicate": duplicate,
            "already_applied": duplicate,
            "record": self._record_out(row, conn),
            "sample_code": row["sample_code"],
            "effective_record_id": effective["id"] if effective else None,
            "effective_value_g": effective["value_g"] if effective else None,
            "superseded": just_superseded or [],
            "counts": self._counts(conn, row["sample_code"]),
        }

    # -- 撤回 / 封存 -----------------------------------------------------
    def withdraw(self, record_id: int, operator: str = "", note: str = "") -> dict[str, Any]:
        """撤回一条未确认补录。只影响这条记录本身。"""
        with self._write() as conn:
            row = self._get_record(conn, record_id)
            if not row:
                raise StoreError("RECORD_NOT_FOUND", "记录不存在", 404)
            if row["status"] != "pending":
                raise StoreError(
                    "NOT_PENDING",
                    _reject_error_message(row["status"]),
                    detail={"status": row["status"]},
                )
            now = fmt(self.clock())
            ok = self._transition(conn, record_id, "pending", "withdraw",
                                  sealed_at=now, resolution=note or "撤回",
                                  note=note or row["note"])
            if not ok:
                raise StoreError("WITHDRAW_CONFLICT", "该记录已被并发修改, 请刷新后重试")
            row = self._get_record(conn, record_id)
            eff = self._effective_row(conn, row["sample_code"])
            return {"record": self._record_out(row, conn),
                    "effective_record_id": eff["id"] if eff else None,
                    "effective_value_g": eff["value_g"] if eff else None}

    def seal(self, sample_code: str, operator: str = "") -> dict[str, Any]:
        """封存小样: 所有待确认项一并冻结, 之后不能再确认或新增。"""
        with self._write() as conn:
            sample = conn.execute("SELECT * FROM samples WHERE code = ?",
                                  (sample_code,)).fetchone()
            if not sample:
                raise StoreError("SAMPLE_NOT_FOUND", f"小样 {sample_code} 不存在", 404)
            now = fmt(self.clock())
            conn.execute(
                "UPDATE samples SET sealed_at = COALESCE(sealed_at, ?) WHERE code = ?",
                (now, sample_code),
            )
            conn.execute(
                "UPDATE records SET status = 'sealed', sealed_at = ?"
                " WHERE sample_code = ? AND status = 'pending'",
                (now, sample_code),
            )
            return self._sample_out(
                conn.execute("SELECT * FROM samples WHERE code = ?", (sample_code,)).fetchone(),
                conn,
            )

    # -- 查询 -----------------------------------------------------------
    def _record_out(self, row: sqlite3.Row, conn: sqlite3.Connection) -> dict[str, Any]:
        out = {
            "record_id": row["id"],
            "sample_code": row["sample_code"],
            "kind": row["kind"],
            "status": row["status"],
            "value_g": row["value_g"],
            "measured_at": row["measured_at"],
            "reason": row["reason"],
            "operator": row["operator"],
            "note": row["note"],
            "resolution": row["resolution"],
            "request_id": row["request_id"],
            "confirm_request_id": row["confirm_request_id"],
            "created_at": row["created_at"],
            "confirmed_at": row["confirmed_at"],
            "confirmed_by": row["confirmed_by"],
            "superseded_by": row["superseded_by"],
            "closed_at": row["sealed_at"],
            "orig_record_id": row["orig_record_id"],
            "chain_root_id": row["chain_root_id"],
        }
        if row["orig_record_id"]:
            target = conn.execute(
                "SELECT id, kind, value_g, measured_at, status FROM records WHERE id = ?",
                (row["orig_record_id"],),
            ).fetchone()
            out["revises"] = dict(target) if target else None
        return out

    def _chain_rows(self, conn: sqlite3.Connection, root_id: int) -> list[sqlite3.Row]:
        return conn.execute(
            "SELECT * FROM records WHERE (chain_root_id = ? OR id = ?) AND status IN"
            " ('confirmed', 'superseded') ORDER BY id",
            (root_id, root_id),
        ).fetchall()

    def get_sample_public(self, sample_code: str) -> dict[str, Any]:
        """公开视图: 只含当前有效值与已确认历史, 不含任何待确认/被撤回的值。"""
        with self._read() as conn:
            sample = conn.execute("SELECT * FROM samples WHERE code = ?",
                                  (sample_code,)).fetchone()
            if not sample:
                raise StoreError("SAMPLE_NOT_FOUND", f"小样 {sample_code} 不存在", 404)
            eff = self._effective_row(conn, sample_code)
            if not eff:
                return {
                    "sample": {"code": sample["code"], "name": sample["name"],
                               "matrix": sample["matrix"],
                               "sealed_at": sample["sealed_at"]},
                    "effective": None,
                    "history": [],
                }
            root_id = eff["chain_root_id"] if eff["kind"] == "supplement" else eff["id"]
            history = []
            for r in self._chain_rows(conn, root_id):
                # superseded_by 在确认时显式写入, 不用 id 顺序推断
                # (补录链可能非线性: 可以针对旧记录重新提交候选并生效)。
                history.append({
                    "record_id": r["id"],
                    "kind": r["kind"],
                    "value_g": r["value_g"],
                    "measured_at": r["measured_at"],
                    "reason": r["reason"],
                    "operator": r["operator"],
                    "confirmed_at": r["confirmed_at"],
                    "current": r["id"] == eff["id"],
                    "superseded_by": r["superseded_by"],
                })
            return {
                "sample": {
                    "code": sample["code"],
                    "name": sample["name"],
                    "matrix": sample["matrix"],
                    "sealed_at": sample["sealed_at"],
                },
                "effective": {
                    "record_id": eff["id"],
                    "kind": eff["kind"],
                    "value_g": eff["value_g"],
                    "measured_at": eff["measured_at"],
                    "reason": eff["reason"],
                    "operator": eff["operator"],
                    "confirmed_at": eff["confirmed_at"],
                    "revises_record_id": eff["orig_record_id"],
                    "revision_of": self._revision_description(conn, eff),
                },
                "history": history,
            }

    def _revision_description(self, conn: sqlite3.Connection, row: sqlite3.Row) -> dict[str, Any] | None:
        if row["kind"] != "supplement":
            return None
        original = conn.execute(
            "SELECT * FROM records WHERE sample_code = ? AND kind = 'original' ORDER BY id LIMIT 1",
            (row["sample_code"],),
        ).fetchone()
        if not original:
            return None
        return {
            "original_record_id": original["id"],
            "original_value_g": original["value_g"],
            "original_measured_at": original["measured_at"],
            "delta_g": round(row["value_g"] - original["value_g"], 6)
            if row["value_g"] is not None and original["value_g"] is not None else None,
        }

    def get_sample_full(self, sample_code: str) -> dict[str, Any]:
        """内部视图: 所有记录及其状态, 用于复核与测试。"""
        with self._read() as conn:
            sample = conn.execute("SELECT * FROM samples WHERE code = ?",
                                  (sample_code,)).fetchone()
            if not sample:
                raise StoreError("SAMPLE_NOT_FOUND", f"小样 {sample_code} 不存在", 404)
            rows = conn.execute(
                "SELECT * FROM records WHERE sample_code = ? ORDER BY id",
                (sample_code,),
            ).fetchall()
            eff = self._effective_row(conn, sample_code)
            return {
                "sample": self._sample_out(sample, conn),
                "effective_record_id": eff["id"] if eff else None,
                "records": [self._record_out(r, conn) for r in rows],
            }

    def get_record(self, record_id: int) -> dict[str, Any]:
        with self._read() as conn:
            row = self._get_record(conn, record_id)
            if not row:
                raise StoreError("RECORD_NOT_FOUND", "记录不存在", 404)
            root_id = row["chain_root_id"] if row["kind"] == "supplement" else row["id"]
            chain = [self._record_out(r, conn) for r in self._chain_rows(conn, root_id)]
            return {"record": self._record_out(row, conn), "chain": chain}

    def list_samples(self) -> list[dict[str, Any]]:
        with self._read() as conn:
            rows = conn.execute("SELECT * FROM samples ORDER BY code").fetchall()
            return [self._sample_out(r, conn) for r in rows]

    # -- 固定样例 -------------------------------------------------------
    def reset(self) -> None:
        with self._write() as conn:
            conn.execute("DELETE FROM requests")
            conn.execute("DELETE FROM records")
            conn.execute("DELETE FROM samples")

    def reseed(self) -> None:
        self.reset()
        with self._write() as conn:
            try:
                conn.execute("DELETE FROM sqlite_sequence")  # 让记录号从 1 开始, 方便核对
            except sqlite3.OperationalError:
                pass  # 从未自增过时该表尚不存在
            self._seed(conn)

    def ensure_seeded(self) -> None:
        with self._read() as conn:
            n = conn.execute("SELECT COUNT(*) AS n FROM samples").fetchone()["n"]
        if n == 0:
            with self._write() as conn:
                n = conn.execute("SELECT COUNT(*) AS n FROM samples").fetchone()["n"]
                if n == 0:
                    self._seed(conn)

    def _seed(self, conn: sqlite3.Connection) -> None:
        """固定样例: 两个小样, 各自一条原始称重, 外加一个可复用的对照小样。"""
        base = datetime(2026, 11, 20, 2, 0, 0, tzinfo=timezone.utc)
        samples = [
            ("SAMPLE-A", "蛋白粉-批次A", "粉末"),
            ("SAMPLE-B", "胶囊-批次B", "固体"),
            ("SAMPLE-C", "对照小样-C", "液体"),
        ]
        for code, name, matrix in samples:
            conn.execute(
                "INSERT INTO samples(code, name, matrix, created_at) VALUES (?,?,?,?)",
                (code, name, matrix, fmt(base - timedelta(days=1))),
            )
            conn.execute(
                "INSERT INTO records(sample_code, kind, status, value_g, measured_at,"
                " operator, note, resolution, created_at, confirmed_at, confirmed_by)"
                " VALUES (?, 'original', 'confirmed', ?, ?, ?, ?, '初始称重', ?, ?, ?)",
                (code, 50.000 + (0.01 if code == "SAMPLE-B" else 0.02 if code == "SAMPLE-C" else 0),
                 fmt(base), "王岚", "初始称重", fmt(base), fmt(base), "王岚"),
            )
