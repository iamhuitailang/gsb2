"""本地样品袋编号服务 —— SQLite 持久化与领域逻辑。

设计要点
--------
* 编号按批次分配, 批次内序号连续; 打印编号形如 ``{batch_code}-{seq:04d}``。
* 序号只增不减: 废弃(废号)只把 ``numbers.status`` 改为 ``voided`` 并保留全部历史,
  分配新号始终取 ``MAX(seq)+1``, 废号永不重新分配。
* 每次批量申请在一个 ``BEGIN IMMEDIATE`` 事务内写入 allocation 记录和整组编号,
  要么整组可见, 要么全部回滚。
* ``allocations.key`` 是客户端提供的「申请标记」(幂等键): 同一标记重试直接返回
  当初那一组; 同标记但参数不同返回 409。
* 补打以编号上的 ``reprint_count`` 为准(只统计成功补打), 补打请求同样支持幂等键;
  对废号的补打返回明确的 409 ``NUMBER_VOIDED`` 并留下 rejected 审计记录。
* 所有写操作在进程内 ``RLock`` 下串行化(配合 SQLite 立即事务), 本机多线程并行
  请求也不会产生区间交叉; 进程崩溃后已提交数据由 SQLite 持久化保证。
"""

from __future__ import annotations

import json
import os
import re
import sqlite3
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any, Iterator

VERSION = "1.0.0"
MAX_QTY = 1000
CODE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$")

# 编号状态
STATUS_ACTIVE = "active"
STATUS_VOIDED = "voided"

# 事件类型
EVT_ALLOCATED = "allocated"
EVT_VOIDED = "voided"
EVT_REPRINTED = "reprinted"
EVT_REPRINT_REJECTED = "reprint_rejected"


class ServiceError(Exception):
    """带机器可读错误码和 HTTP 状态的业务异常。"""

    def __init__(
        self,
        message: str,
        *,
        code: str = "SERVICE_ERROR",
        http_status: int = 400,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.code = code
        self.http_status = http_status
        self.details = details or {}


class ValidationError(ServiceError):
    def __init__(self, message: str, details: dict[str, Any] | None = None) -> None:
        super().__init__(message, code="INVALID_REQUEST", http_status=400, details=details)


class NotFoundError(ServiceError):
    def __init__(self, message: str, code: str = "NOT_FOUND") -> None:
        super().__init__(message, code=code, http_status=404)


class ConflictError(ServiceError):
    def __init__(self, message: str, code: str = "CONFLICT", details: dict[str, Any] | None = None) -> None:
        super().__init__(message, code=code, http_status=409, details=details)


def now_iso() -> str:
    """UTC, 秒级, 带 Z 后缀, 可字典序排序。"""
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def make_code(batch_code: str, seq: int) -> str:
    """生成打印在样品袋上的编号。序号超过 9999 时自然变宽, 不截断。"""
    return f"{batch_code}-{seq:04d}"


def _dumps(obj: Any) -> str:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


SCHEMA = """
CREATE TABLE IF NOT EXISTS batches (
    code       TEXT PRIMARY KEY,
    name       TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

-- 每个样品编号一行; code 即印在袋子上的编号, 全局唯一。
CREATE TABLE IF NOT EXISTS numbers (
    code              TEXT PRIMARY KEY,
    batch_code        TEXT NOT NULL REFERENCES batches(code),
    seq               INTEGER NOT NULL,          -- 批次内连续序号, 废号也占用
    purpose           TEXT NOT NULL,              -- 该编号当前/最初的用途
    content           TEXT NOT NULL,              -- 打印内容(原样保存, 补打时原样返回)
    status            TEXT NOT NULL DEFAULT 'active',  -- active | voided
    allocation_key    TEXT NOT NULL,              -- 产生它的申请标记
    first_allocated_at TEXT NOT NULL,             -- 初次申请时间
    voided_at         TEXT,
    void_reason       TEXT,
    reprint_count     INTEGER NOT NULL DEFAULT 0, -- 成功补打次数
    last_reprinted_at  TEXT,
    UNIQUE(batch_code, seq)
);

-- 批量申请的幂等记录: 一个申请标记对应且仅对应一整组编号。
CREATE TABLE IF NOT EXISTS allocations (
    key           TEXT PRIMARY KEY,
    batch_code    TEXT NOT NULL,
    qty           INTEGER NOT NULL,
    start_seq     INTEGER NOT NULL,
    end_seq       INTEGER NOT NULL,
    purpose       TEXT NOT NULL,
    content       TEXT NOT NULL,
    created_at    TEXT NOT NULL,
    response_json TEXT NOT NULL                   -- 首次成功时的完整响应(重放用)
);

-- 补打幂等记录: 同一补打标记重试返回同一次补打结果, 不重复计数。
CREATE TABLE IF NOT EXISTS reprint_requests (
    key           TEXT PRIMARY KEY,
    code          TEXT NOT NULL,
    outcome       TEXT NOT NULL,                  -- succeeded | rejected
    http_status   INTEGER NOT NULL,
    response_json TEXT NOT NULL,
    created_at    TEXT NOT NULL
);

-- 编号级审计事件流。
CREATE TABLE IF NOT EXISTS events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    code        TEXT NOT NULL,
    type        TEXT NOT NULL,
    at          TEXT NOT NULL,
    detail_json TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_numbers_batch_status ON numbers(batch_code, status);
CREATE INDEX IF NOT EXISTS idx_events_code_id ON events(code, id);
"""


class Store:
    """SQLite 存储 + 领域操作。线程安全(进程内串行化)。"""

    def __init__(self, db_path: str | os.PathLike[str]) -> None:
        self.db_path = str(db_path)
        parent = os.path.dirname(os.path.abspath(self.db_path))
        os.makedirs(parent, exist_ok=True)
        self._lock = threading.RLock()
        self._closed = False
        # autocommit 模式, 事务由 _tx 显式控制; 单连接 + 锁 => 同进程串行访问。
        self._conn = sqlite3.connect(
            self.db_path, check_same_thread=False, isolation_level=None, timeout=10
        )
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.execute("PRAGMA busy_timeout=5000")
        self._conn.execute("PRAGMA foreign_keys=ON")
        self._conn.execute("PRAGMA synchronous=FULL")
        self._conn.executescript(SCHEMA)

    def close(self) -> None:
        with self._lock:
            if not self._closed:
                self._conn.close()
                self._closed = True

    @contextmanager
    def _tx(self) -> Iterator[sqlite3.Connection]:
        conn = self._conn
        conn.execute("BEGIN IMMEDIATE")
        try:
            yield conn
            conn.execute("COMMIT")
        except BaseException:
            conn.execute("ROLLBACK")
            raise

    # ---------------------------------------------------------------- batches

    def create_batch(self, code: str, name: str | None = None) -> dict[str, Any]:
        code = self._validate_batch_code(code)
        name = (name or code).strip() or code
        now = now_iso()
        with self._lock:
            try:
                with self._tx() as conn:
                    conn.execute(
                        "INSERT INTO batches(code, name, created_at) VALUES (?, ?, ?)",
                        (code, name, now),
                    )
            except sqlite3.IntegrityError:
                row = self._conn.execute("SELECT * FROM batches WHERE code=?", (code,)).fetchone()
                data = dict(row)
                data["existed"] = True
                return data
        row = self._conn.execute("SELECT * FROM batches WHERE code=?", (code,)).fetchone()
        data = dict(row)
        data["existed"] = False
        return data

    @staticmethod
    def _validate_batch_code(code: Any) -> str:
        if not isinstance(code, str) or not CODE_RE.match(code):
            raise ValidationError(
                "批次编号 code 必须是 1~32 位字母/数字/下划线/连字符, 且以字母或数字开头",
                details={"received": code if isinstance(code, str) else type(code).__name__},
            )
        return code

    def list_batches(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT b.code AS code, b.name AS name, b.created_at AS created_at,
                       COUNT(n.code) AS total,
                       COALESCE(SUM(CASE WHEN n.status = 'active' THEN 1 ELSE 0 END), 0) AS active,
                       COALESCE(SUM(CASE WHEN n.status = 'voided' THEN 1 ELSE 0 END), 0) AS voided,
                       COALESCE(MAX(n.seq), 0) + 1 AS next_seq
                FROM batches b
                LEFT JOIN numbers n ON n.batch_code = b.code
                GROUP BY b.code
                ORDER BY b.created_at, b.code
                """
            ).fetchall()
            return [dict(r) for r in rows]

    def _get_batch_or_404(self, conn: sqlite3.Connection, code: str) -> sqlite3.Row:
        row = conn.execute("SELECT * FROM batches WHERE code=?", (code,)).fetchone()
        if row is None:
            raise NotFoundError(f"批次不存在: {code}", code="BATCH_NOT_FOUND")
        return row

    # ------------------------------------------------------------- allocations

    def allocate(
        self,
        batch_code: str,
        qty: Any,
        purpose: Any,
        content: Any = None,
        key: Any = None,
    ) -> dict[str, Any]:
        """申请一组连续编号。同 key 重放返回原组; 成功时整组提交。"""
        batch_code = self._validate_batch_code(batch_code)
        qty = self._validate_qty(qty)
        purpose = self._validate_text(purpose, "purpose", required=True, max_len=200)
        if content is None:
            content = purpose
        content = self._validate_text(content, "content", required=True, max_len=8000)
        if key is None or (isinstance(key, str) and not key.strip()):
            key = "auto-" + uuid.uuid4().hex[:16]
        if not isinstance(key, str) or len(key) > 128:
            raise ValidationError("idempotency_key 必须是不超过 128 字符的字符串")
        key = key.strip()

        with self._lock:
            # 1) 幂等重放: 标记已存在 => 返回当初那一组(参数不一致则冲突)。
            existing = self._conn.execute(
                "SELECT * FROM allocations WHERE key=?", (key,)
            ).fetchone()
            if existing is not None:
                if (
                    existing["batch_code"] != batch_code
                    or existing["qty"] != qty
                    or existing["purpose"] != purpose
                    or existing["content"] != content
                ):
                    raise ConflictError(
                        f"申请标记 {key} 已用于另一组申请, 同一标记必须携带相同参数",
                        code="IDEMPOTENCY_KEY_MISMATCH",
                        details={
                            "key": key,
                            "original": {
                                "batch_code": existing["batch_code"],
                                "qty": existing["qty"],
                                "purpose": existing["purpose"],
                                "content": existing["content"],
                            },
                            "requested": {
                                "batch_code": batch_code,
                                "qty": qty,
                                "purpose": purpose,
                                "content": content,
                            },
                        },
                    )
                payload = json.loads(existing["response_json"])
                payload["replayed"] = True
                return payload

            # 2) 新申请: 立即事务内校验批次、取序号、整组写入。
            now = now_iso()
            try:
                with self._tx() as conn:
                    self._get_batch_or_404(conn, batch_code)
                    start = conn.execute(
                        "SELECT COALESCE(MAX(seq), 0) + 1 AS s FROM numbers WHERE batch_code=?",
                        (batch_code,),
                    ).fetchone()["s"]
                    end = start + qty - 1

                    numbers: list[dict[str, Any]] = []
                    for i in range(qty):
                        seq = start + i
                        code = make_code(batch_code, seq)
                        conn.execute(
                            """
                            INSERT INTO numbers(
                                code, batch_code, seq, purpose, content, status,
                                allocation_key, first_allocated_at
                            ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?)
                            """,
                            (code, batch_code, seq, purpose, content, key, now),
                        )
                        conn.execute(
                            "INSERT INTO events(code, type, at, detail_json) VALUES (?, ?, ?, ?)",
                            (
                                code,
                                EVT_ALLOCATED,
                                now,
                                _dumps(
                                    {
                                        "batch_code": batch_code,
                                        "seq": seq,
                                        "purpose": purpose,
                                        "content": content,
                                        "key": key,
                                    }
                                ),
                            ),
                        )
                        numbers.append(
                            {
                                "code": code,
                                "batch_code": batch_code,
                                "seq": seq,
                                "purpose": purpose,
                                "content": content,
                                "status": STATUS_ACTIVE,
                                "first_allocated_at": now,
                                "reprint_count": 0,
                                "voided_at": None,
                            }
                        )

                    payload = {
                        "key": key,
                        "batch_code": batch_code,
                        "qty": qty,
                        "start_seq": start,
                        "end_seq": end,
                        "purpose": purpose,
                        "content": content,
                        "created_at": now,
                        "replayed": False,
                        "numbers": numbers,
                    }
                    conn.execute(
                        """
                        INSERT INTO allocations(
                            key, batch_code, qty, start_seq, end_seq,
                            purpose, content, created_at, response_json
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            key,
                            batch_code,
                            qty,
                            start,
                            end,
                            purpose,
                            content,
                            now,
                            _dumps(payload),
                        ),
                    )
            except sqlite3.IntegrityError as exc:
                # 跨进程/极端并发下唯一键冲突: 回滚后按幂等重放处理。
                row = self._conn.execute(
                    "SELECT * FROM allocations WHERE key=?", (key,)
                ).fetchone()
                if row is not None:
                    payload = json.loads(row["response_json"])
                    payload["replayed"] = True
                    return payload
                raise ConflictError(f"申请写入冲突: {exc}", code="ALLOCATION_CONFLICT") from exc

            return payload

    def get_allocation(self, key: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute("SELECT * FROM allocations WHERE key=?", (key,)).fetchone()
            if row is None:
                return None
            payload = json.loads(row["response_json"])
            payload["replayed"] = False
            return payload

    def list_allocations(self, batch_code: str | None = None) -> list[dict[str, Any]]:
        with self._lock:
            if batch_code:
                rows = self._conn.execute(
                    """
                    SELECT key, batch_code, qty, start_seq, end_seq,
                           purpose, created_at
                    FROM allocations WHERE batch_code=?
                    ORDER BY rowid
                    """,
                    (batch_code,),
                ).fetchall()
            else:
                rows = self._conn.execute(
                    """
                    SELECT key, batch_code, qty, start_seq, end_seq,
                           purpose, created_at
                    FROM allocations ORDER BY rowid
                    """
                ).fetchall()
            return [dict(r) for r in rows]

    # --------------------------------------------------------------- numbers

    def _number_detail_locked(self, code: str) -> dict[str, Any]:
        row = self._conn.execute("SELECT * FROM numbers WHERE code=?", (code,)).fetchone()
        if row is None:
            raise NotFoundError(f"编号不存在: {code}", code="NUMBER_NOT_FOUND")
        detail = dict(row)
        events = self._conn.execute(
            "SELECT type, at, detail_json FROM events WHERE code=? ORDER BY id", (code,)
        ).fetchall()
        detail["history"] = [
            {"type": e["type"], "at": e["at"], "detail": json.loads(e["detail_json"] or "{}")}
            for e in events
        ]
        return detail

    def get_number(self, code: str) -> dict[str, Any]:
        with self._lock:
            return self._number_detail_locked(code)

    def list_numbers(
        self,
        batch_code: str | None = None,
        status: str | None = None,
        limit: int = 200,
        offset: int = 0,
    ) -> dict[str, Any]:
        if status is not None and status not in (STATUS_ACTIVE, STATUS_VOIDED):
            raise ValidationError("status 只能是 active 或 voided")
        try:
            limit = max(1, min(int(limit), 1000))
            offset = max(0, int(offset))
        except (TypeError, ValueError) as exc:
            raise ValidationError("limit/offset 必须是整数") from exc

        where: list[str] = []
        params: list[Any] = []
        if batch_code:
            where.append("batch_code = ?")
            params.append(batch_code)
        if status:
            where.append("status = ?")
            params.append(status)
        where_sql = (" WHERE " + " AND ".join(where)) if where else ""

        with self._lock:
            total = self._conn.execute(
                f"SELECT COUNT(*) AS c FROM numbers{where_sql}", params
            ).fetchone()["c"]
            rows = self._conn.execute(
                f"SELECT * FROM numbers{where_sql} ORDER BY batch_code, seq LIMIT ? OFFSET ?",
                [*params, limit, offset],
            ).fetchall()
            return {"total": total, "limit": limit, "offset": offset, "numbers": [dict(r) for r in rows]}

    def void_number(self, code: str, reason: Any = None) -> dict[str, Any]:
        """废弃编号(废号)。不可逆; 已废弃再调用返回幂等结果, 不重复写事件。"""
        reason_text = self._validate_optional_text(reason, "reason", max_len=500)
        with self._lock:
            detail = self._number_detail_locked(code)
            if detail["status"] == STATUS_VOIDED:
                detail["changed"] = False
                detail["already_voided"] = True
                return {"ok": True, "changed": False, "already_voided": True, "number": detail}

            now = now_iso()
            with self._tx() as conn:
                conn.execute(
                    "UPDATE numbers SET status=?, voided_at=?, void_reason=? WHERE code=?",
                    (STATUS_VOIDED, now, reason_text, code),
                )
                conn.execute(
                    "INSERT INTO events(code, type, at, detail_json) VALUES (?, ?, ?, ?)",
                    (code, EVT_VOIDED, now, _dumps({"reason": reason_text})),
                )
            detail = self._number_detail_locked(code)
            detail["changed"] = True
            detail["already_voided"] = False
            return {"ok": True, "changed": True, "already_voided": False, "number": detail}

    def reprint_number(self, code: str, key: Any = None) -> tuple[int, dict[str, Any]]:
        """补打。返回 (HTTP 状态码, 响应体)。

        * 有效编号: reprint_count + 1, 返回原始用途与内容; 带 key 时同 key 重放
          返回首次补打结果, 不重复计数。
        * 废号: 返回 409 NUMBER_VOIDED 的明确结果, 记录 rejected 审计; 带 key 时
          重放同样的拒绝结果。
        """
        if key is not None and (not isinstance(key, str) or not key.strip() or len(key) > 128):
            raise ValidationError("idempotency_key 必须是不超过 128 字符的非空字符串")
        key = key.strip() if isinstance(key, str) and key.strip() else None

        with self._lock:
            detail = self._number_detail_locked(code)

            # 幂等重放: 该补打标记已有结果(成功或被拒)。
            if key is not None:
                req = self._conn.execute(
                    "SELECT * FROM reprint_requests WHERE key=?", (key,)
                ).fetchone()
                if req is not None:
                    body = json.loads(req["response_json"])
                    body["replayed"] = True
                    return int(req["http_status"]), body

            now = now_iso()

            if detail["status"] == STATUS_VOIDED:
                body = {
                    "ok": False,
                    "error": "NUMBER_VOIDED",
                    "message": f"编号 {code} 是已废弃的废号, 不能补打; 历史保留且该编号永不重新分配",
                    "number": {
                        "code": code,
                        "status": STATUS_VOIDED,
                        "purpose": detail["purpose"],
                        "content": detail["content"],
                        "first_allocated_at": detail["first_allocated_at"],
                        "voided_at": detail["voided_at"],
                        "void_reason": detail["void_reason"],
                        "reprint_count": detail["reprint_count"],
                    },
                }
                with self._tx() as conn:
                    conn.execute(
                        "INSERT INTO events(code, type, at, detail_json) VALUES (?, ?, ?, ?)",
                        (code, EVT_REPRINT_REJECTED, now, _dumps({"key": key, "reason": "number_voided"})),
                    )
                    if key is not None:
                        conn.execute(
                            """
                            INSERT INTO reprint_requests(key, code, outcome, http_status, response_json, created_at)
                            VALUES (?, ?, 'rejected', 409, ?, ?)
                            """,
                            (key, code, _dumps(body), now),
                        )
                return 409, body

            # 有效编号: 计数 +1 并留痕。
            new_count = int(detail["reprint_count"]) + 1
            with self._tx() as conn:
                conn.execute(
                    "UPDATE numbers SET reprint_count = reprint_count + 1, last_reprinted_at = ? WHERE code=?",
                    (now, code),
                )
                conn.execute(
                    "INSERT INTO events(code, type, at, detail_json) VALUES (?, ?, ?, ?)",
                    (
                        code,
                        EVT_REPRINTED,
                        now,
                        _dumps({"reprint_no": new_count, "key": key}),
                    ),
                )
                number_detail = self._number_detail_locked(code)
                body = {
                    "ok": True,
                    "reprint": {
                        "code": code,
                        "reprint_no": new_count,
                        "reprint_count": new_count,
                        "purpose": detail["purpose"],
                        "content": detail["content"],
                        "printed_at": now,
                        "idempotency_key": key,
                    },
                    "number": number_detail,
                }
                if key is not None:
                    conn.execute(
                        """
                        INSERT INTO reprint_requests(key, code, outcome, http_status, response_json, created_at)
                        VALUES (?, ?, 'succeeded', 200, ?, ?)
                        """,
                        (key, code, _dumps(body), now),
                    )
            return 200, body

    # ------------------------------------------------------------- validation

    @staticmethod
    def _validate_qty(qty: Any) -> int:
        if isinstance(qty, bool) or not isinstance(qty, int):
            raise ValidationError("qty 必须是整数")
        if qty < 1 or qty > MAX_QTY:
            raise ValidationError(f"qty 必须在 1~{MAX_QTY} 之间", details={"received": qty})
        return qty

    @staticmethod
    def _validate_text(value: Any, field: str, *, required: bool, max_len: int) -> str:
        if value is None:
            if required:
                raise ValidationError(f"缺少必填字段: {field}")
            return ""
        if not isinstance(value, str):
            raise ValidationError(f"字段 {field} 必须是字符串")
        text = value.strip()
        if required and not text:
            raise ValidationError(f"字段 {field} 不能为空")
        if len(text) > max_len:
            raise ValidationError(f"字段 {field} 长度不能超过 {max_len} 字符")
        return text

    @classmethod
    def _validate_optional_text(cls, value: Any, field: str, max_len: int) -> str | None:
        if value is None:
            return None
        text = cls._validate_text(value, field, required=False, max_len=max_len)
        return text or None
