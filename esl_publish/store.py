"""SQLite 持久化与模板发布领域逻辑。

并发模型
--------
* 草稿是一条只增版本链：``draft_revisions`` 保存每个版本的完整内容，
  ``draft_current`` 记录当前版本号。编辑请求必须携带打开时看到的
  ``base_version``，在一个 ``BEGIN IMMEDIATE`` 事务里做
  「比较版本号 -> 追加新版本 -> 推进当前指针」，因此同一基版本的两个
  编辑最多一个成功，失败方拿到 409 和当前草稿用于重试。
* 发布（publish）只做一件事：把请求指定的某个草稿版本内容复制成一条
  不可变的 ``published_versions`` 记录（内容以规范 JSON 文本快照存储，
  之后草稿怎么改都不影响已发布版本）。
* 门店指针 ``stores.current_version_id`` 的切换同样是 CAS：切换请求携带
  读取时看到的 ``expected_version``，事务内比对后才更新；陈旧切换返回
  409 并带上当前指针。每次切换尝试（成功或冲突）都写入
  ``switch_events``，记录原版本（from/expected）与去向（to）。

所有写操作都是单个 SQLite 事务，失败即回滚，不会留下半套状态。
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any, Optional

from .template import TEMPLATE_ID

MAX_CONTENT_BYTES = 256 * 1024
_STORE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")

SCHEMA = """
CREATE TABLE IF NOT EXISTS draft_revisions (
    template_id  TEXT NOT NULL,
    version      INTEGER NOT NULL CHECK (version >= 1),
    content      TEXT NOT NULL,
    actor        TEXT,
    created_at   TEXT NOT NULL,
    PRIMARY KEY (template_id, version)
);

CREATE TABLE IF NOT EXISTS draft_current (
    template_id  TEXT PRIMARY KEY,
    version      INTEGER NOT NULL,
    updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS published_versions (
    seq            INTEGER PRIMARY KEY AUTOINCREMENT,
    id             TEXT NOT NULL UNIQUE,
    template_id    TEXT NOT NULL,
    draft_version  INTEGER NOT NULL,
    content        TEXT NOT NULL,
    actor          TEXT,
    note           TEXT,
    created_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS stores (
    store_id              TEXT PRIMARY KEY,
    name                  TEXT NOT NULL,
    current_version_id    TEXT REFERENCES published_versions(id),
    created_at            TEXT NOT NULL,
    updated_at            TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS switch_events (
    id                    INTEGER PRIMARY KEY AUTOINCREMENT,
    store_id              TEXT NOT NULL REFERENCES stores(store_id),
    actor                 TEXT,
    expected_version_id   TEXT,
    from_version_id       TEXT,
    to_version_id         TEXT NOT NULL REFERENCES published_versions(id),
    status                TEXT NOT NULL CHECK (status IN ('committed', 'conflict')),
    detail                TEXT,
    created_at            TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_switch_events_store_id
    ON switch_events(store_id, id DESC);
"""


# ---------------------------------------------------------------------------
# 领域异常：HTTP 层按 status/code 映射
# ---------------------------------------------------------------------------

class DomainError(Exception):
    status = 400
    code = "bad_request"

    def __init__(self, message: str, payload: Optional[dict] = None):
        super().__init__(message)
        self.message = message
        self.payload = payload or {}


class InvalidTemplate(DomainError):
    status = 400
    code = "invalid_template"


class DraftConflict(DomainError):
    status = 409
    code = "draft_conflict"


class DraftVersionNotFound(DomainError):
    status = 404
    code = "draft_version_not_found"


class VersionNotFound(DomainError):
    status = 404
    code = "version_not_found"


class StoreNotFound(DomainError):
    status = 404
    code = "store_not_found"


class StoreAlreadyExists(DomainError):
    status = 409
    code = "store_already_exists"


class SwitchConflict(DomainError):
    status = 409
    code = "switch_conflict"


class BadRequest(DomainError):
    status = 400
    code = "bad_request"


# ---------------------------------------------------------------------------
# 工具函数
# ---------------------------------------------------------------------------

def now_iso() -> str:
    """UTC 秒级时间戳（带时区，可排序、可比较）。"""
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def canonical_json(obj: Any) -> str:
    """键排序、无多余空白的规范 JSON；同一内容无论键顺序如何都得到同一文本。"""
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def parse_content(text: str) -> dict[str, Any]:
    obj = json.loads(text)
    if not isinstance(obj, dict):
        raise InvalidTemplate("模板内容必须是 JSON 对象")
    return obj


def content_sha256(content_text: str) -> str:
    return hashlib.sha256(content_text.encode("utf-8")).hexdigest()


def validate_template_content(content: Any) -> dict:
    """对请求体里的模板内容做轻量结构校验，返回规范化后的 dict。"""
    if not isinstance(content, dict):
        raise InvalidTemplate("content 必须是 JSON 对象")
    name = content.get("name")
    if not isinstance(name, str) or not name.strip():
        raise InvalidTemplate("content.name 必须是非空字符串")
    elements = content.get("elements")
    if not isinstance(elements, list) or not elements:
        raise InvalidTemplate("content.elements 必须是非空数组")
    for index, element in enumerate(elements):
        if not isinstance(element, dict):
            raise InvalidTemplate(f"content.elements[{index}] 必须是对象")
        if not isinstance(element.get("id"), str) or not element["id"].strip():
            raise InvalidTemplate(f"content.elements[{index}].id 必须是非空字符串")
        if not isinstance(element.get("field"), str) or not element["field"].strip():
            raise InvalidTemplate(f"content.elements[{index}].field 必须是非空字符串")
    if len(canonical_json(content).encode("utf-8")) > MAX_CONTENT_BYTES:
        raise InvalidTemplate(f"模板内容超过 {MAX_CONTENT_BYTES // 1024}KiB 上限")
    return content


def _as_positive_int(value: Any, field: str) -> int:
    # bool 是 int 的子类，显式排除
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise BadRequest(f"{field} 必须是正整数")
    return value


def _as_optional_str(value: Any, field: str, max_len: int = 128) -> Optional[str]:
    if value is None:
        return None
    if not isinstance(value, str) or not value.strip():
        raise BadRequest(f"{field} 必须是非空字符串")
    value = value.strip()
    if len(value) > max_len:
        raise BadRequest(f"{field} 长度不能超过 {max_len}")
    return value


@contextmanager
def immediate_transaction(conn: sqlite3.Connection):
    """显式 ``BEGIN IMMEDIATE`` 事务。

    * 正常退出时提交；
    * 抛出异常时回滚；
    * 允许分支内先显式 ``COMMIT``（例如冲突审计已落库、随后再抛 409），
      此时回滚会得到 ``no transaction is active``，忽略即可并原样抛出异常。
    """
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield
        conn.execute("COMMIT")
    except BaseException:
        try:
            conn.execute("ROLLBACK")
        except sqlite3.OperationalError:
            pass
        raise


# ---------------------------------------------------------------------------
# 视图序列化
# ---------------------------------------------------------------------------

def _draft_view(row: sqlite3.Row) -> dict:
    return {
        "template_id": row["template_id"],
        "version": row["version"],
        "content": parse_content(row["content"]),
        "updated_at": row["updated_at"],
    }


def _version_view(row: Any, *, include_content: bool = True) -> dict:
    view = {
        "id": row["id"],
        "seq": row["seq"],
        "template_id": row["template_id"],
        "draft_version": row["draft_version"],
        "actor": row["actor"],
        "note": row["note"],
        "created_at": row["created_at"],
        "content_sha256": content_sha256(row["content"])[:16],
    }
    if include_content:
        view["content"] = parse_content(row["content"])
    return view


def _store_view(row: sqlite3.Row) -> dict:
    """row 需同时包含 stores.* 与 JOIN 出来的 p_* 列。"""
    view = {
        "store_id": row["store_id"],
        "name": row["name"],
        "current_version_id": row["current_version_id"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }
    if row["p_id"] is not None:
        version_data = {
            "id": row["p_id"],
            "seq": row["p_seq"],
            "template_id": row["p_template_id"],
            "draft_version": row["p_draft_version"],
            "content": row["p_content"],
            "actor": row["p_actor"],
            "note": row["p_note"],
            "created_at": row["p_created_at"],
        }
        view["current_version"] = _version_view(version_data)
    return view


def _event_view(row: sqlite3.Row) -> dict:
    detail = row["detail"]
    return {
        "id": row["id"],
        "store_id": row["store_id"],
        "actor": row["actor"],
        "expected_version_id": row["expected_version_id"],
        "from_version_id": row["from_version_id"],
        "to_version_id": row["to_version_id"],
        "status": row["status"],
        "detail": json.loads(detail) if detail else None,
        "created_at": row["created_at"],
    }


# 门店查询的 JOIN 列别名
_STORE_SELECT = """
    SELECT s.store_id, s.name, s.current_version_id, s.created_at, s.updated_at,
           p.seq AS p_seq, p.id AS p_id, p.template_id AS p_template_id,
           p.draft_version AS p_draft_version, p.content AS p_content,
           p.actor AS p_actor, p.note AS p_note, p.created_at AS p_created_at
    FROM stores s
    LEFT JOIN published_versions p ON p.id = s.current_version_id
"""


# ---------------------------------------------------------------------------
# 存储
# ---------------------------------------------------------------------------

class TemplateStore:
    """所有方法都在短事务内完成；每个请求使用独立连接，可被多线程并发调用。"""

    def __init__(self, db_path: str, seed_template: dict, seed_stores: list[dict]):
        self.db_path = os.path.abspath(db_path)
        self._seed_template = seed_template
        self._seed_stores = seed_stores
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        # isolation_level=None：使用显式 BEGIN IMMEDIATE，事务边界完全由我们控制
        conn = sqlite3.connect(self.db_path, timeout=15.0, isolation_level=None)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA busy_timeout=15000")
        conn.execute("PRAGMA foreign_keys=ON")
        return conn

    def _init_db(self) -> None:
        os.makedirs(os.path.dirname(self.db_path) or ".", exist_ok=True)
        conn = self._connect()
        try:
            conn.executescript(SCHEMA)
            row = conn.execute(
                "SELECT COUNT(*) AS n FROM draft_current WHERE template_id = ?",
                (TEMPLATE_ID,),
            ).fetchone()
            if row["n"] == 0:
                self._seed(conn)
        finally:
            conn.close()

    def _seed(self, conn: sqlite3.Connection) -> None:
        """首次启动：写入内置模板的草稿 v1、发布 v1 与三家门店指针。"""
        ts = now_iso()
        content_text = canonical_json(self._seed_template)
        conn.execute("BEGIN IMMEDIATE")
        try:
            conn.execute(
                "INSERT INTO draft_revisions"
                " (template_id, version, content, actor, created_at)"
                " VALUES (?, 1, ?, 'system', ?)",
                (TEMPLATE_ID, content_text, ts),
            )
            conn.execute(
                "INSERT INTO draft_current (template_id, version, updated_at)"
                " VALUES (?, 1, ?)",
                (TEMPLATE_ID, ts),
            )
            conn.execute(
                "INSERT INTO published_versions"
                " (seq, id, template_id, draft_version, content, actor, note, created_at)"
                " VALUES (1, 'v1', ?, 1, ?, 'system', '内置演示模板的初始发布', ?)",
                (TEMPLATE_ID, content_text, ts),
            )
            for store in self._seed_stores:
                conn.execute(
                    "INSERT INTO stores"
                    " (store_id, name, current_version_id, created_at, updated_at)"
                    " VALUES (?, ?, 'v1', ?, ?)",
                    (store["store_id"], store["name"], ts, ts),
                )
            conn.execute("COMMIT")
        except Exception:
            conn.execute("ROLLBACK")
            raise

    # ---------------- 健康 / 草稿 ----------------

    def health(self) -> dict:
        return {"ok": True, "service": "esl-template-publisher", "time": now_iso()}

    def get_draft(self) -> dict:
        conn = self._connect()
        try:
            row = conn.execute(
                """
                SELECT c.template_id, c.version, c.updated_at, r.content
                FROM draft_current c
                JOIN draft_revisions r
                  ON r.template_id = c.template_id AND r.version = c.version
                WHERE c.template_id = ?
                """,
                (TEMPLATE_ID,),
            ).fetchone()
            if row is None:
                raise DomainError("草稿尚未初始化")
            return _draft_view(row)
        finally:
            conn.close()

    def save_draft(self, base_version: Any, content: Any, actor: Optional[str]) -> dict:
        """基于 ``base_version`` 保存新草稿版本（CAS）。成功返回新草稿视图。"""
        base = _as_positive_int(base_version, "base_version")
        validate_template_content(content)
        content_text = canonical_json(content)
        actor = _as_optional_str(actor, "actor", 64)

        conn = self._connect()
        try:
            with immediate_transaction(conn):
                current = conn.execute(
                    "SELECT version, updated_at FROM draft_current WHERE template_id = ?",
                    (TEMPLATE_ID,),
                ).fetchone()
                if current is None:
                    raise DomainError("草稿尚未初始化")
                current_version = current["version"]
                if base != current_version:
                    rev = conn.execute(
                        "SELECT content FROM draft_revisions"
                        " WHERE template_id = ? AND version = ?",
                        (TEMPLATE_ID, current_version),
                    ).fetchone()
                    current_content = parse_content(rev["content"]) if rev else {}
                    raise DraftConflict(
                        f"草稿已被他人修改：你打开的是 v{base}，当前是 v{current_version}；"
                        "请基于当前版本重试",
                        payload={"current": {
                            "template_id": TEMPLATE_ID,
                            "version": current_version,
                            "content": current_content,
                            "updated_at": current["updated_at"],
                        }},
                    )

                new_version = current_version + 1
                ts = now_iso()
                conn.execute(
                    "INSERT INTO draft_revisions"
                    " (template_id, version, content, actor, created_at)"
                    " VALUES (?, ?, ?, ?, ?)",
                    (TEMPLATE_ID, new_version, content_text, actor, ts),
                )
                conn.execute(
                    "UPDATE draft_current SET version = ?, updated_at = ?"
                    " WHERE template_id = ?",
                    (new_version, ts, TEMPLATE_ID),
                )
        finally:
            conn.close()
        return self.get_draft()

    # ---------------- 发布版本 ----------------

    def list_versions(self) -> dict:
        conn = self._connect()
        try:
            rows = conn.execute(
                "SELECT * FROM published_versions ORDER BY seq ASC"
            ).fetchall()
            return {"versions": [_version_view(r, include_content=False) for r in rows]}
        finally:
            conn.close()

    def get_version(self, version_id: str) -> dict:
        if not isinstance(version_id, str) or not version_id.strip():
            raise BadRequest("version id 必须是非空字符串")
        conn = self._connect()
        try:
            row = conn.execute(
                "SELECT * FROM published_versions WHERE id = ?", (version_id,)
            ).fetchone()
            if row is None:
                raise VersionNotFound(f"发布版本 {version_id} 不存在")
            return {"version": _version_view(row)}
        finally:
            conn.close()

    def get_latest_version(self) -> dict:
        """全局最新发布版本（「读取当前版本」的全局入口；门店级指向见 get_store）。"""
        conn = self._connect()
        try:
            row = conn.execute(
                "SELECT * FROM published_versions ORDER BY seq DESC LIMIT 1"
            ).fetchone()
            if row is None:
                raise VersionNotFound("还没有任何发布版本")
            return {"version": _version_view(row)}
        finally:
            conn.close()

    def publish(self, draft_version: Any, actor: Optional[str],
                note: Optional[str]) -> dict:
        """把指定草稿版本的内容快照为新的不可变发布版本。"""
        draft_ver = _as_positive_int(draft_version, "draft_version")
        actor = _as_optional_str(actor, "actor", 64)
        note = _as_optional_str(note, "note", 256)

        conn = self._connect()
        try:
            with immediate_transaction(conn):
                rev = conn.execute(
                    "SELECT content, template_id FROM draft_revisions"
                    " WHERE template_id = ? AND version = ?",
                    (TEMPLATE_ID, draft_ver),
                ).fetchone()
                if rev is None:
                    raise DraftVersionNotFound(
                        f"草稿版本 v{draft_ver} 不存在，无法按确认内容发布"
                    )
                next_seq = conn.execute(
                    "SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq"
                    " FROM published_versions"
                ).fetchone()["next_seq"]
                version_id = f"v{next_seq}"
                ts = now_iso()
                conn.execute(
                    "INSERT INTO published_versions"
                    " (seq, id, template_id, draft_version, content, actor, note, created_at)"
                    " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    (next_seq, version_id, rev["template_id"], draft_ver,
                     rev["content"], actor, note, ts),
                )
        finally:
            conn.close()
        return self.get_version(version_id)

    # ---------------- 门店指针与切换审计 ----------------

    def list_stores(self) -> dict:
        conn = self._connect()
        try:
            rows = conn.execute(_STORE_SELECT + " ORDER BY s.store_id ASC").fetchall()
            return {"stores": [_store_view(r) for r in rows]}
        finally:
            conn.close()

    def get_store(self, store_id: str) -> dict:
        conn = self._connect()
        try:
            row = conn.execute(
                _STORE_SELECT + " WHERE s.store_id = ?", (store_id,)
            ).fetchone()
            if row is None:
                raise StoreNotFound(f"门店 {store_id} 不存在")
            return {"store": _store_view(row)}
        finally:
            conn.close()

    def create_store(self, store_id: Any, name: Any,
                     initial_version: Optional[str] = None) -> dict:
        if not isinstance(store_id, str) or not _STORE_ID_RE.match(store_id):
            raise BadRequest("store_id 只能包含字母、数字、下划线、连字符，长度 1-64")
        if not isinstance(name, str) or not name.strip():
            raise BadRequest("name 必须是非空字符串")
        name = name.strip()
        if len(name) > 128:
            raise BadRequest("name 长度不能超过 128")
        if initial_version is not None:
            if not isinstance(initial_version, str) or not initial_version.strip():
                raise BadRequest("initial_version 必须是非空字符串")

        conn = self._connect()
        try:
            with immediate_transaction(conn):
                existing = conn.execute(
                    "SELECT store_id FROM stores WHERE store_id = ?", (store_id,)
                ).fetchone()
                if existing is not None:
                    raise StoreAlreadyExists(
                        f"门店 {store_id} 已存在",
                        payload={"store": self._store_by_id_locked(conn, store_id)},
                    )
                if initial_version is None:
                    row = conn.execute(
                        "SELECT id FROM published_versions ORDER BY seq DESC LIMIT 1"
                    ).fetchone()
                    if row is None:
                        raise VersionNotFound("还没有任何发布版本，无法创建门店")
                    initial_version = row["id"]
                else:
                    row = conn.execute(
                        "SELECT id FROM published_versions WHERE id = ?",
                        (initial_version,),
                    ).fetchone()
                    if row is None:
                        raise VersionNotFound(
                            f"初始发布版本 {initial_version} 不存在"
                        )
                ts = now_iso()
                conn.execute(
                    "INSERT INTO stores"
                    " (store_id, name, current_version_id, created_at, updated_at)"
                    " VALUES (?, ?, ?, ?, ?)",
                    (store_id, name, initial_version, ts, ts),
                )
        finally:
            conn.close()
        return self.get_store(store_id)

    def _store_by_id_locked(self, conn: sqlite3.Connection, store_id: str) -> dict:
        row = conn.execute(
            _STORE_SELECT + " WHERE s.store_id = ?", (store_id,)
        ).fetchone()
        return _store_view(row) if row is not None else {"store_id": store_id}

    def switch_store(self, store_id: str, to_version: Any,
                    expected_version: Optional[str] = None,
                    actor: Optional[str] = None,
                    reason: Optional[str] = None) -> dict:
        """把门店指针切到 ``to_version``（通常是回退到旧版本）。

        携带 ``expected_version`` 时执行 CAS：只有指针仍等于该版本才提交；
        否则记录一条 conflict 审计并抛出 :class:`SwitchConflict`（409），
        异常 payload 中带门店当前指针，供调用方读取后重试。
        """
        if not isinstance(store_id, str) or not store_id.strip():
            raise BadRequest("store_id 必须是非空字符串")
        if not isinstance(to_version, str) or not to_version.strip():
            raise BadRequest("to_version 必须是已发布版本 id")
        if expected_version is not None and (
            not isinstance(expected_version, str) or not expected_version.strip()
        ):
            raise BadRequest("expected_version 必须是非空字符串或 null")
        actor = _as_optional_str(actor, "actor", 64)
        reason = _as_optional_str(reason, "reason", 256)

        conn = self._connect()
        try:
            with immediate_transaction(conn):
                store_row = conn.execute(
                    "SELECT store_id, current_version_id FROM stores"
                    " WHERE store_id = ?",
                    (store_id,),
                ).fetchone()
                if store_row is None:
                    raise StoreNotFound(f"门店 {store_id} 不存在")

                target_row = conn.execute(
                    "SELECT id FROM published_versions WHERE id = ?", (to_version,)
                ).fetchone()
                if target_row is None:
                    raise VersionNotFound(
                        f"目标发布版本 {to_version} 不存在，无法切换"
                    )

                current = store_row["current_version_id"]
                ts = now_iso()

                if expected_version is not None and expected_version != current:
                    # CAS 失败：指针已被他人移动。把这次陈旧切换作为 conflict
                    # 审计落库（原版本=调用方携带的 expected，去向=to_version），
                    # 提交后再抛 409，并在 payload 里带回当前指针供重试。
                    detail = {"actual_current_version": current}
                    if reason:
                        detail["reason"] = reason
                    cursor = conn.execute(
                        "INSERT INTO switch_events"
                        " (store_id, actor, expected_version_id, from_version_id,"
                        "  to_version_id, status, detail, created_at)"
                        " VALUES (?, ?, ?, ?, ?, 'conflict', ?, ?)",
                        (store_id, actor, expected_version, expected_version,
                         to_version, canonical_json(detail), ts),
                    )
                    event_id = cursor.lastrowid
                    conn.execute("COMMIT")

                    event_row = conn.execute(
                        "SELECT * FROM switch_events WHERE id = ?", (event_id,)
                    ).fetchone()
                    store_view = self._store_by_id_locked(conn, store_id)
                    raise SwitchConflict(
                        f"门店 {store_id} 当前指向 {current}，"
                        f"不是你打开时的 {expected_version}；本次切换未生效，"
                        "请读取当前版本后重试",
                        payload={"current": store_view,
                                 "event": _event_view(event_row)},
                    )

                # CAS 匹配（或调用方显式不携带 expected 的强制切换）：
                # 审计记录与指针推进在同一事务内提交，原子生效。
                detail = {"reason": reason} if reason else None
                cursor = conn.execute(
                    "INSERT INTO switch_events"
                    " (store_id, actor, expected_version_id, from_version_id,"
                    "  to_version_id, status, detail, created_at)"
                    " VALUES (?, ?, ?, ?, ?, 'committed', ?, ?)",
                    (store_id, actor, expected_version, current, to_version,
                     canonical_json(detail) if detail else None, ts),
                )
                event_id = cursor.lastrowid
                conn.execute(
                    "UPDATE stores SET current_version_id = ?, updated_at = ?"
                    " WHERE store_id = ?",
                    (to_version, ts, store_id),
                )
                event_row = conn.execute(
                    "SELECT * FROM switch_events WHERE id = ?", (event_id,)
                ).fetchone()
                store_view = self._store_by_id_locked(conn, store_id)
                return {"store": store_view, "event": _event_view(event_row)}
        finally:
            conn.close()

    def list_switches(self, store_id: str, limit: int = 100) -> dict:
        if not isinstance(store_id, str) or not store_id.strip():
            raise BadRequest("store_id 必须是非空字符串")
        try:
            limit = max(1, min(int(limit), 500))
        except (TypeError, ValueError):
            limit = 100
        conn = self._connect()
        try:
            store = conn.execute(
                "SELECT store_id FROM stores WHERE store_id = ?", (store_id,)
            ).fetchone()
            if store is None:
                raise StoreNotFound(f"门店 {store_id} 不存在")
            rows = conn.execute(
                "SELECT * FROM switch_events WHERE store_id = ?"
                " ORDER BY id DESC LIMIT ?",
                (store_id, limit),
            ).fetchall()
            return {"store_id": store_id, "events": [_event_view(r) for r in rows]}
        finally:
            conn.close()
