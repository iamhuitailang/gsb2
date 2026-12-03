"""SQLite 持久化：公布批次（不可变快照）、更正单、冲突留存、审计事件。

数据库文件默认 ``data/filmindex.db``（已被 .gitignore 的 *.db 规则忽略）。
演示脚本使用 ``tmp/demo-film.db`` 做可重复的端到端演练。
所有写操作在进程内用一把锁串行化，并以事务提交，保证“预览不改状态、
一次确认只产生一个批次”。
"""

from __future__ import annotations

import json
import os
import sqlite3
import threading
from datetime import datetime
from pathlib import Path
from typing import Any

from . import seed

DEFAULT_DB_PATH = Path(__file__).resolve().parent.parent / "data" / "filmindex.db"

SCHEMA = """
CREATE TABLE IF NOT EXISTS batches (
    batch_id      TEXT PRIMARY KEY,
    seq           INTEGER NOT NULL UNIQUE,
    parent_id     TEXT,
    based_on      TEXT,
    label         TEXT NOT NULL,
    submitter     TEXT,
    summary       TEXT,
    published_at  TEXT NOT NULL,
    baseline      INTEGER NOT NULL DEFAULT 0,
    ops_json      TEXT NOT NULL,
    snapshot_json TEXT NOT NULL,
    sha256        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS corrections (
    correction_id TEXT PRIMARY KEY,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    submitter     TEXT,
    title         TEXT NOT NULL,
    base_batch_id TEXT NOT NULL,
    ops_json      TEXT NOT NULL,
    preview_json  TEXT,
    status        TEXT NOT NULL,                 -- previewed | confirmed | conflicted
    conflict_json TEXT,
    result_batch_id TEXT
);

CREATE TABLE IF NOT EXISTS conflicts (
    conflict_id  TEXT PRIMARY KEY,
    created_at   TEXT NOT NULL,
    page_key     TEXT,
    kind         TEXT NOT NULL,
    submitter    TEXT,
    correction_id TEXT,
    claim        TEXT,
    report_json  TEXT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'unresolved'
);

CREATE TABLE IF NOT EXISTS events (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    ts         TEXT NOT NULL,
    kind       TEXT NOT NULL,
    payload_json TEXT NOT NULL
);
"""


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _dumps(obj: Any) -> str:
    return json.dumps(obj, ensure_ascii=False, sort_keys=True)


def _loads(text: str | None, default: Any = None) -> Any:
    if text is None:
        return default
    return json.loads(text)


class Store:
    def __init__(self, db_path: str | os.PathLike[str] | None = None):
        self.db_path = Path(db_path) if db_path else DEFAULT_DB_PATH
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(
            str(self.db_path), check_same_thread=False, isolation_level=None
        )
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.execute("PRAGMA foreign_keys=ON")
        self._conn.executescript(SCHEMA)
        self._seed_baseline_if_empty()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    # ------------------------------------------------------------------ seed
    def _seed_baseline_if_empty(self) -> None:
        with self._lock:
            count = self._conn.execute("SELECT COUNT(*) AS n FROM batches").fetchone()["n"]
            if count > 0:
                return
            state = seed.baseline_state()
            snapshot = _dumps(state)
            digest = _sha(snapshot)
            ts = "1987-06-01T09:00:00+08:00"  # 虚构的旧批注索引公布时间
            self._conn.execute(
                """INSERT INTO batches
                   (batch_id, seq, parent_id, based_on, label, submitter, summary,
                    published_at, baseline, ops_json, snapshot_json, sha256)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    seed.BATCH_B1, 1, None, None, seed.BATCH_B1_LABEL,
                    seed.BATCH_B1_SUBMITTER,
                    "初始公布版：登记 CE-46875 的卷/帧号段、缺段帧位与第3页两份副本；"
                    "确认首选 R1:F09（旧抄找号 CZ-46875/R1/F09）。",
                    ts, 1, "[]", snapshot, digest,
                ),
            )
            self._event("seed_baseline", {"batch_id": seed.BATCH_B1, "ts": ts})

    # -------------------------------------------------------------- helpers
    def _event(self, kind: str, payload: dict[str, Any]) -> None:
        self._conn.execute(
            "INSERT INTO events (ts, kind, payload_json) VALUES (?,?,?)",
            (now_iso(), kind, _dumps(payload)),
        )

    def event(self, kind: str, payload: dict[str, Any]) -> None:
        with self._lock:
            self._event(kind, payload)

    @staticmethod
    def _batch_row(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "batch_id": row["batch_id"],
            "seq": row["seq"],
            "parent_id": row["parent_id"],
            "based_on": row["based_on"],
            "label": row["label"],
            "submitter": row["submitter"],
            "summary": row["summary"],
            "published_at": row["published_at"],
            "baseline": bool(row["baseline"]),
            "ops": _loads(row["ops_json"], []),
            "snapshot": _loads(row["snapshot_json"], {}),
            "sha256": row["sha256"],
        }

    @staticmethod
    def _correction_row(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "correction_id": row["correction_id"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
            "submitter": row["submitter"],
            "title": row["title"],
            "base_batch_id": row["base_batch_id"],
            "ops": _loads(row["ops_json"], []),
            "preview": _loads(row["preview_json"]),
            "status": row["status"],
            "conflict": _loads(row["conflict_json"]),
            "result_batch_id": row["result_batch_id"],
        }

    @staticmethod
    def _conflict_row(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "conflict_id": row["conflict_id"],
            "created_at": row["created_at"],
            "page_key": row["page_key"],
            "kind": row["kind"],
            "submitter": row["submitter"],
            "correction_id": row["correction_id"],
            "claim": row["claim"],
            "report": _loads(row["report_json"], {}),
            "status": row["status"],
        }

    # --------------------------------------------------------------- batches
    def list_batches(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute("SELECT * FROM batches ORDER BY seq").fetchall()
        return [self._batch_row(r) for r in rows]

    def get_batch(self, batch_id: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM batches WHERE batch_id=?", (batch_id,)
            ).fetchone()
        return self._batch_row(row) if row else None

    def head_batch(self) -> dict[str, Any]:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM batches ORDER BY seq DESC LIMIT 1"
            ).fetchone()
        if row is None:  # 理论上 seed 后不会发生
            raise RuntimeError("数据库中没有任何公布批次")
        return self._batch_row(row)

    def batches_after(self, batch_id: str) -> list[dict[str, Any]]:
        base = self.get_batch(batch_id)
        if base is None:
            return []
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM batches WHERE seq > ? ORDER BY seq", (base["seq"],)
            ).fetchall()
        return [self._batch_row(r) for r in rows]

    def insert_batch(
        self,
        *,
        batch_id: str,
        seq: int,
        parent_id: str,
        based_on: str,
        label: str,
        submitter: str,
        summary: str,
        ops: list[dict[str, Any]],
        snapshot: dict[str, Any],
    ) -> dict[str, Any]:
        ts = now_iso()
        snapshot_json = _dumps(snapshot)
        with self._lock:
            self._conn.execute(
                """INSERT INTO batches
                   (batch_id, seq, parent_id, based_on, label, submitter, summary,
                    published_at, baseline, ops_json, snapshot_json, sha256)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    batch_id, seq, parent_id, based_on, label, submitter, summary,
                    ts, 0, _dumps(ops), snapshot_json, _sha(snapshot_json),
                ),
            )
            self._event(
                "batch_published",
                {"batch_id": batch_id, "submitter": submitter, "ops": ops, "summary": summary},
            )
        return self.get_batch(batch_id)  # type: ignore[return-value]

    def next_batch_seq(self) -> int:
        with self._lock:
            row = self._conn.execute("SELECT COALESCE(MAX(seq),0) AS m FROM batches").fetchone()
        return int(row["m"]) + 1

    # ------------------------------------------------------------ corrections
    def insert_correction(
        self, *, correction_id: str, submitter: str, title: str,
        base_batch_id: str, ops: list[dict[str, Any]], preview: dict[str, Any],
    ) -> dict[str, Any]:
        ts = now_iso()
        with self._lock:
            self._conn.execute(
                """INSERT INTO corrections
                   (correction_id, created_at, updated_at, submitter, title,
                    base_batch_id, ops_json, preview_json, status)
                   VALUES (?,?,?,?,?,?,?,?,?)""",
                (
                    correction_id, ts, ts, submitter, title, base_batch_id,
                    _dumps(ops), _dumps(preview), "previewed",
                ),
            )
            self._event("correction_previewed", {
                "correction_id": correction_id, "submitter": submitter,
                "base_batch_id": base_batch_id, "affected": preview.get("affected_page_keys"),
            })
        return self.get_correction(correction_id)  # type: ignore[return-value]

    def update_correction_preview(self, correction_id: str, preview: dict[str, Any]) -> None:
        with self._lock:
            self._conn.execute(
                "UPDATE corrections SET preview_json=?, updated_at=? WHERE correction_id=?",
                (_dumps(preview), now_iso(), correction_id),
            )

    def get_correction(self, correction_id: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM corrections WHERE correction_id=?", (correction_id,)
            ).fetchone()
        return self._correction_row(row) if row else None

    def list_corrections(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM corrections ORDER BY rowid"
            ).fetchall()
        return [self._correction_row(r) for r in rows]

    def mark_correction_confirmed(self, correction_id: str, result_batch_id: str) -> None:
        with self._lock:
            self._conn.execute(
                "UPDATE corrections SET status='confirmed', result_batch_id=?, updated_at=? "
                "WHERE correction_id=?",
                (result_batch_id, now_iso(), correction_id),
            )

    def mark_correction_conflicted(self, correction_id: str, report: dict[str, Any]) -> None:
        with self._lock:
            self._conn.execute(
                "UPDATE corrections SET status='conflicted', conflict_json=?, updated_at=? "
                "WHERE correction_id=?",
                (_dumps(report), now_iso(), correction_id),
            )
            self._event("correction_conflicted", {
                "correction_id": correction_id,
                "overlap_pages": report.get("overlap_pages"),
                "current_head": report.get("current_head"),
            })

    def next_correction_id(self) -> str:
        with self._lock:
            row = self._conn.execute("SELECT COUNT(*) AS n FROM corrections").fetchone()
        return f"CR-{int(row['n']) + 1:04d}"

    # --------------------------------------------------------------- conflicts
    def insert_conflict(
        self, *, conflict_id: str, page_key: str | None, kind: str, submitter: str,
        correction_id: str, claim: str, report: dict[str, Any],
    ) -> dict[str, Any]:
        ts = now_iso()
        with self._lock:
            self._conn.execute(
                """INSERT INTO conflicts
                   (conflict_id, created_at, page_key, kind, submitter,
                    correction_id, claim, report_json, status)
                   VALUES (?,?,?,?,?,?,?,?,?)""",
                (conflict_id, ts, page_key, kind, submitter, correction_id, claim,
                 _dumps(report), "unresolved"),
            )
            self._event("conflict_preserved", {
                "conflict_id": conflict_id, "page_key": page_key,
                "correction_id": correction_id,
            })
        return self.get_conflict(conflict_id)  # type: ignore[return-value]

    def get_conflict(self, conflict_id: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM conflicts WHERE conflict_id=?", (conflict_id,)
            ).fetchone()
        return self._conflict_row(row) if row else None

    def list_conflicts(self, page_key: str | None = None) -> list[dict[str, Any]]:
        with self._lock:
            if page_key:
                rows = self._conn.execute(
                    "SELECT * FROM conflicts WHERE page_key=? ORDER BY rowid", (page_key,)
                ).fetchall()
            else:
                rows = self._conn.execute("SELECT * FROM conflicts ORDER BY rowid").fetchall()
        return [self._conflict_row(r) for r in rows]

    def next_conflict_id(self) -> str:
        with self._lock:
            row = self._conn.execute("SELECT COUNT(*) AS n FROM conflicts").fetchone()
        return f"CF-{int(row['n']) + 1:04d}"

    def list_events(self, limit: int = 100) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM events ORDER BY id DESC LIMIT ?", (limit,)
            ).fetchall()
        return [
            {"id": r["id"], "ts": r["ts"], "kind": r["kind"],
             "payload": _loads(r["payload_json"], {})}
            for r in rows
        ]


def _sha(text: str) -> str:
    import hashlib

    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]
