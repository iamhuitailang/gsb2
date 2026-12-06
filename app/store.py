"""修订日志存储层。

数据模型（全部落在一个 SQLite 文件里，服务重启后状态不丢）：

- revisions：追加式修订日志。每条修订有全局递增的顺序位置 seq，记录提交时
  基于的版本 base_seq，以及把基准文本变成修订后文本的一组编辑（position/delete/replace）。
- meta：每个文档的当前版本、最早仍保留的修订位置、保留期设置。

读位置就是「客户端已经看到的最后一个 seq」，下一次读用 seq > after 续传。
保留期缩短后，旧修订被压缩，过期位置由一份完整快照文本替换，并给出新位置。
"""

from __future__ import annotations

import json
import sqlite3
import threading
from dataclasses import dataclass


class RevisionError(Exception):
    """请求本身不合法（参数错误 / 文档不存在），对应 4xx 但非冲突。"""

    status = 400


class NotFoundError(RevisionError):
    status = 404


class VersionMissingError(RevisionError):
    """客户端基于的版本已经不在保留的历史里，无法判断能否安全追加。"""

    status = 409


class ConflictError(RevisionError):
    """同处冲突：rebase 后编辑区间与已提交修订重叠。"""

    status = 409


@dataclass(frozen=True)
class Revision:
    seq: int
    doc_id: str
    base_seq: int
    author: str
    edits: list
    content: str
    created_at: str


def _now_iso() -> str:
    from datetime import datetime, timezone

    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _validate_edits(edits) -> list:
    if not isinstance(edits, list) or not edits:
        raise RevisionError("edits 必须是非空数组")
    cleaned = []
    for edit in edits:
        if not isinstance(edit, dict):
            raise RevisionError("每个 edit 必须是对象")
        position = edit.get("position")
        delete = edit.get("delete", 0)
        replace = edit.get("replace", "")
        if isinstance(position, bool) or not isinstance(position, int) or position < 0:
            raise RevisionError("edit.position 必须是非负整数")
        if isinstance(delete, bool) or not isinstance(delete, int) or delete < 0:
            raise RevisionError("edit.delete 必须是非负整数")
        if not isinstance(replace, str):
            raise RevisionError("edit.replace 必须是字符串")
        cleaned.append({"position": position, "delete": delete, "replace": replace})
    # 编辑按基准文本中的位置从后往前应用，保证前面的编辑不影响后面的坐标
    cleaned.sort(key=lambda e: e["position"], reverse=True)
    return cleaned


def _apply_edits(text: str, edits: list) -> str:
    result = text
    for edit in sorted(edits, key=lambda e: e["position"], reverse=True):
        pos, delete, replace = edit["position"], edit["delete"], edit["replace"]
        if pos + delete > len(result):
            raise RevisionError(
                f"编辑越界：position={pos}, delete={delete}，但基准文本长度只有 {len(result)}"
            )
        result = result[:pos] + replace + result[pos + delete:]
    return result


def _transform_edits(base_edits, new_edits):
    """把基于旧版本的 new_edits 平移到 base_edits 已提交之后的坐标上。

    每个编辑表示为半开区间 [position, position + delete)，delete=0 时是纯插入。
    逐条按位置顺序处理已提交编辑：
    - 新编辑完全在已提交编辑之后：位置按其长度差平移；
    - 完全在之前：不受影响；
    - 区间重叠，或两者在同一位置都是零长度插入：判定为同处冲突。
    返回 (平移后的新编辑, 冲突时的已提交编辑或 None)。
    """
    transformed = [dict(e) for e in new_edits]
    for committed in sorted(base_edits, key=lambda e: (e["position"], e["delete"])):
        c_pos, c_end = committed["position"], committed["position"] + committed["delete"]
        c_delta = len(committed["replace"]) - committed["delete"]
        for edit in transformed:
            e_pos = edit["position"]
            if committed["delete"] == 0:
                # 已提交的是纯插入：同位置插入无法自动排序，判冲突；其后整体平移
                if e_pos == c_pos:
                    return None, committed
                if e_pos > c_pos:
                    edit["position"] += c_delta
                continue
            e_end = e_pos + edit["delete"]
            if e_pos >= c_end:
                # 完全在已提交编辑之后（含紧贴右边界的零长度插入）：整体平移
                edit["position"] += c_delta
            elif e_end <= c_pos:
                # 完全在之前（含紧贴左边界的零长度插入）：不受影响
                continue
            else:
                return None, committed
    return transformed, None


class RevisionStore:
    def __init__(self, db_path: str):
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.execute("PRAGMA foreign_keys=ON")
        self._create_schema()

    def _create_schema(self) -> None:
        with self._conn:
            self._conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS revisions (
                    -- 位置 seq 是「每个文档内」从 0 开始的顺序号，不是全局自增键
                    seq        INTEGER NOT NULL,
                    doc_id     TEXT NOT NULL,
                    base_seq   INTEGER NOT NULL,
                    author     TEXT NOT NULL,
                    edits      TEXT NOT NULL,
                    content    TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    PRIMARY KEY (doc_id, seq)
                );
                CREATE INDEX IF NOT EXISTS idx_revisions_doc_seq
                    ON revisions(doc_id, seq);

                CREATE TABLE IF NOT EXISTS meta (
                    doc_id        TEXT PRIMARY KEY,
                    current_seq   INTEGER NOT NULL,
                    oldest_seq    INTEGER NOT NULL,
                    retain        INTEGER NOT NULL,
                    created_at    TEXT NOT NULL,
                    updated_at    TEXT NOT NULL
                );
                """
            )

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    # ---------- 文档 ----------

    def create_document(self, doc_id: str, content: str = "", retain: int = 100) -> None:
        if not isinstance(doc_id, str) or not doc_id:
            raise RevisionError("doc_id 必须是非空字符串")
        if not isinstance(content, str):
            raise RevisionError("content 必须是字符串")
        if isinstance(retain, bool) or not isinstance(retain, int) or retain < 1:
            raise RevisionError("retain 必须是 >= 1 的整数")
        with self._lock, self._conn:
            row = self._conn.execute(
                "SELECT 1 FROM meta WHERE doc_id = ?", (doc_id,)
            ).fetchone()
            if row is not None:
                raise RevisionError(f"文档 {doc_id} 已存在")
            now = _now_iso()
            # 尚无真实修订时最早保留位置记为 1：seq=0 是建文档基线，永远可作基准
            self._conn.execute(
                "INSERT INTO meta(doc_id, current_seq, oldest_seq, retain, created_at, updated_at)"
                " VALUES (?, 0, 1, ?, ?, ?)",
                (doc_id, retain, now, now),
            )
            self._conn.execute(
                "INSERT INTO revisions(seq, doc_id, base_seq, author, edits, content, created_at)"
                " VALUES (0, ?, -1, 'system', '[]', ?, ?)",
                (doc_id, content, now),
            )

    def get_document(self, doc_id: str) -> dict:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM meta WHERE doc_id = ?", (doc_id,)
            ).fetchone()
            if row is None:
                raise NotFoundError(f"文档不存在：{doc_id}")
            current = self._conn.execute(
                "SELECT content, created_at FROM revisions WHERE doc_id = ? AND seq = ?",
                (doc_id, row["current_seq"]),
            ).fetchone()
            return {
                "doc_id": row["doc_id"],
                "current_seq": row["current_seq"],
                "oldest_seq": row["oldest_seq"],
                "retain": row["retain"],
                "content": current["content"],
                "updated_at": row["updated_at"],
                "created_at": row["created_at"],
            }

    def list_documents(self) -> list:
        with self._lock:
            rows = self._conn.execute(
                "SELECT doc_id FROM meta ORDER BY doc_id"
            ).fetchall()
            return [self.get_document(r["doc_id"]) for r in rows]

    def _base_text(self, doc_id: str, base_seq: int) -> str:
        row = self._conn.execute(
            "SELECT content FROM revisions WHERE doc_id = ? AND seq = ?",
            (doc_id, base_seq),
        ).fetchone()
        if row is None:
            raise RevisionError(f"基准版本 {base_seq} 不存在或已被压缩")
        return row["content"]

    # ---------- 写入 ----------

    def submit(self, doc_id: str, base_seq: int, edits, author: str) -> dict:
        if isinstance(base_seq, bool) or not isinstance(base_seq, int) or base_seq < 0:
            raise RevisionError("base_seq 必须是非负整数")
        if not isinstance(author, str) or not author:
            raise RevisionError("author 必须是非空字符串")
        edits = _validate_edits(edits)

        with self._lock, self._conn:
            meta = self._conn.execute(
                "SELECT * FROM meta WHERE doc_id = ?", (doc_id,)
            ).fetchone()
            if meta is None:
                raise NotFoundError(f"文档不存在：{doc_id}")

            # 基准版本已被保留期压缩掉：无法判断能否安全追加，要求客户端先合并当前版。
            # seq=0 是建文档基线，永久保留，永远可以作为基准。
            if base_seq != 0 and base_seq < meta["oldest_seq"]:
                current_text = self._base_text(doc_id, meta["current_seq"])
                raise _version_missing(
                    doc_id, base_seq, meta["oldest_seq"],
                    meta["current_seq"], current_text,
                )

            base_text = self._base_text(doc_id, base_seq)

            # 先按基准文本校验编辑自身是否越界
            _apply_edits(base_text, edits)

            # 把基准版本之后已提交的修订依次 rebase 到本次编辑上，检测同处冲突
            committed_rows = self._conn.execute(
                "SELECT seq, edits FROM revisions WHERE doc_id = ? AND seq > ? ORDER BY seq",
                (doc_id, base_seq),
            ).fetchall()
            for row in committed_rows:
                edits, conflict = _transform_edits(json.loads(row["edits"]), edits)
                if conflict is not None:
                    current_text = self._base_text(doc_id, meta["current_seq"])
                    conflicting = self._conn.execute(
                        "SELECT seq, author, edits, content FROM revisions"
                        " WHERE doc_id = ? AND seq = ?",
                        (doc_id, row["seq"]),
                    ).fetchone()
                    raise _conflict(
                        doc_id,
                        meta["current_seq"],
                        current_text,
                        base_seq,
                        base_text,
                        conflicting,
                    )

            new_content = _apply_edits(
                self._base_text(doc_id, meta["current_seq"]), edits
            )
            now = _now_iso()
            seq = meta["current_seq"] + 1  # 文档内顺序位置
            self._conn.execute(
                "INSERT INTO revisions(seq, doc_id, base_seq, author, edits, content, created_at)"
                " VALUES (?, ?, ?, ?, ?, ?, ?)",
                (seq, doc_id, base_seq, author,
                 json.dumps(edits, ensure_ascii=False), new_content, now),
            )
            self._conn.execute(
                "UPDATE meta SET current_seq = ?, updated_at = ? WHERE doc_id = ?",
                (seq, now, doc_id),
            )
            self._enforce_retention_locked(doc_id)
            return self._revision_to_dict(
                self._conn.execute(
                    "SELECT * FROM revisions WHERE doc_id = ? AND seq = ?",
                    (doc_id, seq),
                ).fetchone()
            )

    # ---------- 读取 ----------

    def read(self, doc_id: str, after: int, limit: int = 20) -> dict:
        if isinstance(after, bool) or not isinstance(after, int) or after < 0:
            raise RevisionError("after 必须是非负整数")
        if isinstance(limit, bool) or not isinstance(limit, int) or limit < 1:
            raise RevisionError("limit 必须是 >= 1 的整数")
        limit = min(limit, 100)

        with self._lock:
            meta = self._conn.execute(
                "SELECT * FROM meta WHERE doc_id = ?", (doc_id,)
            ).fetchone()
            if meta is None:
                raise NotFoundError(f"文档不存在：{doc_id}")

            # 客户端记忆的位置落在被压缩窗口之内（错过过修订）才需要快照重置。
            # after == oldest_seq - 1 时一条都没漏，直接从最早保留的修订续读即可。
            if after > 0 and after < meta["oldest_seq"] - 1:
                snapshot = self._conn.execute(
                    "SELECT content, seq FROM revisions WHERE doc_id = ? AND seq = ?",
                    (doc_id, meta["oldest_seq"]),
                ).fetchone()
                return {
                    "doc_id": doc_id,
                    "reset": True,
                    "reason": "read_position_expired",
                    "new_after": snapshot["seq"],
                    "snapshot": snapshot["content"],
                    "revisions": [],
                    "has_more": False,
                    "oldest_seq": meta["oldest_seq"],
                    "current_seq": meta["current_seq"],
                }

            rows = self._conn.execute(
                "SELECT * FROM revisions WHERE doc_id = ? AND seq > ? ORDER BY seq LIMIT ?",
                (doc_id, after, limit),
            ).fetchall()
            revisions = [self._revision_to_dict(r) for r in rows]
            next_after = rows[-1]["seq"] if rows else after
            has_more = len(rows) == limit and self._conn.execute(
                "SELECT 1 FROM revisions WHERE doc_id = ? AND seq > ? LIMIT 1",
                (doc_id, next_after),
            ).fetchone() is not None
            return {
                "doc_id": doc_id,
                "reset": False,
                "after": after,
                "next_after": next_after,
                "revisions": revisions,
                "has_more": has_more,
                "oldest_seq": meta["oldest_seq"],
                "current_seq": meta["current_seq"],
            }

    # ---------- 保留期 ----------

    def set_retention(self, doc_id: str, retain: int) -> dict:
        if isinstance(retain, bool) or not isinstance(retain, int) or retain < 1:
            raise RevisionError("retain 必须是 >= 1 的整数")
        with self._lock, self._conn:
            meta = self._conn.execute(
                "SELECT * FROM meta WHERE doc_id = ?", (doc_id,)
            ).fetchone()
            if meta is None:
                raise NotFoundError(f"文档不存在：{doc_id}")
            self._conn.execute(
                "UPDATE meta SET retain = ?, updated_at = ? WHERE doc_id = ?",
                (retain, _now_iso(), doc_id),
            )
            self._enforce_retention_locked(doc_id)
            return self.get_document(doc_id)

    def _enforce_retention_locked(self, doc_id: str) -> None:
        """每个文档保留最新 retain 条修订（不含 seq=0 的建文档基线）。

        被压缩的修订直接删除；最早保留的修订带着完整 content，本身就是可替换的快照，
        因此过期读位置永远能回到一份完整版本。
        """
        meta = self._conn.execute(
            "SELECT * FROM meta WHERE doc_id = ?", (doc_id,)
        ).fetchone()
        if meta is None:
            return
        # 保留窗口是 (current_seq - retain, current_seq]，窗口左侧之外的全部压缩
        cutoff = max(0, meta["current_seq"] - meta["retain"])
        if cutoff >= meta["oldest_seq"]:
            self._conn.execute(
                "DELETE FROM revisions WHERE doc_id = ? AND seq > 0 AND seq <= ?",
                (doc_id, cutoff),
            )
            # seq=0 基线始终保留；有修订被压缩时，最早保留位置右移到 cutoff + 1
            self._conn.execute(
                "UPDATE meta SET oldest_seq = ? WHERE doc_id = ?",
                (max(1, cutoff + 1), doc_id),
            )

    # ---------- 序列化 ----------

    @staticmethod
    def _revision_to_dict(row: sqlite3.Row) -> dict:
        return {
            "seq": row["seq"],
            "doc_id": row["doc_id"],
            "base_seq": row["base_seq"],
            "author": row["author"],
            "edits": json.loads(row["edits"]),
            "content": row["content"],
            "created_at": row["created_at"],
        }


def _version_missing(doc_id, base_seq, oldest_seq, current_seq, current_text):
    """构造「基准版本已过期」错误，携带当前完整版本供客户端合并。"""
    err = VersionMissingError(
        f"基准版本 {base_seq} 已不在保留的历史中（最早保留 seq={oldest_seq}）"
    )
    err.payload = {
        "error": "base_version_missing",
        "message": str(err),
        "doc_id": doc_id,
        "your_base_seq": base_seq,
        "oldest_seq": oldest_seq,
        "current_seq": current_seq,
        "current_content": current_text,
    }
    return err


def _conflict(doc_id, current_seq, current_text, base_seq, base_text, conflicting_row):
    """构造同处冲突错误，携带当前版与需要合并的修订内容。"""
    err = ConflictError(
        f"与修订 seq={conflicting_row['seq']} 在同一位置冲突，需要合并后重试"
    )
    err.payload = {
        "error": "edit_conflict",
        "message": str(err),
        "doc_id": doc_id,
        "current_seq": current_seq,
        "current_content": current_text,
        "your_base_seq": base_seq,
        "your_base_content": base_text,
        "conflicting_revision": {
            "seq": conflicting_row["seq"],
            "author": conflicting_row["author"],
            "edits": json.loads(conflicting_row["edits"]),
            "content": conflicting_row["content"],
        },
    }
    return err
