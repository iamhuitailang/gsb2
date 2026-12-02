"""SQLite 持久化与业务编排。

所有写操作走显式事务; 批次确认用 ``BEGIN IMMEDIATE`` 串行化,
配合版本号 + 区间重叠检测实现乐观并发: 同一旧版本上的重叠更正只有一组生效。
"""

from __future__ import annotations

import json
import os
import re
import secrets
import sqlite3
from contextlib import contextmanager
from datetime import date, datetime
from decimal import Decimal
from typing import Any, Iterator

from . import engine
from .errors import ApiError, bad_request, not_found
from .jsonutil import dumps_json

SCHEMA = """
CREATE TABLE IF NOT EXISTS ruler (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    version    INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS segment (
    id              TEXT PRIMARY KEY,
    ruler_id        TEXT NOT NULL REFERENCES ruler(id),
    seq             INTEGER NOT NULL,
    valid_from      TEXT NOT NULL,
    valid_to        TEXT NOT NULL,
    coefficient     TEXT NOT NULL,
    known_on        TEXT NOT NULL,
    batch_id        TEXT,
    version_at_apply INTEGER,
    created_at      TEXT NOT NULL,
    UNIQUE (ruler_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_segment_ruler_date
    ON segment(ruler_id, valid_from, valid_to);

CREATE TABLE IF NOT EXISTS reading (
    id           TEXT PRIMARY KEY,
    ruler_id     TEXT NOT NULL REFERENCES ruler(id),
    raw_value    TEXT NOT NULL,
    measured_on  TEXT NOT NULL,
    recorded_on  TEXT NOT NULL,
    note         TEXT,
    created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reading_ruler_measured
    ON reading(ruler_id, measured_on);

CREATE TABLE IF NOT EXISTS correction_batch (
    id            TEXT PRIMARY KEY,
    ruler_id      TEXT NOT NULL REFERENCES ruler(id),
    base_version  INTEGER NOT NULL,
    status        TEXT NOT NULL,  -- pending | applied | conflicted | cancelled
    preview_json  TEXT,
    conflict_json TEXT,
    created_at    TEXT NOT NULL,
    confirmed_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_batch_ruler_status
    ON correction_batch(ruler_id, status);

CREATE TABLE IF NOT EXISTS batch_item (
    id         TEXT PRIMARY KEY,
    batch_id   TEXT NOT NULL REFERENCES correction_batch(id),
    ord        INTEGER NOT NULL,
    valid_from TEXT NOT NULL,
    valid_to   TEXT NOT NULL,
    coefficient TEXT NOT NULL,
    known_on   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS document (
    seq            INTEGER PRIMARY KEY,
    doc_no         TEXT NOT NULL UNIQUE,
    reading_id     TEXT NOT NULL REFERENCES reading(id),
    ruler_id       TEXT NOT NULL REFERENCES ruler(id),
    issued_on      TEXT NOT NULL,
    raw_value      TEXT NOT NULL,
    coefficient    TEXT,
    value          TEXT NOT NULL,
    status         TEXT NOT NULL,
    snapshot_json  TEXT NOT NULL,
    reissue_of     TEXT,
    change_json    TEXT,
    created_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_document_reading ON document(reading_id, seq);
"""

RULER_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,39}$")


def now_iso() -> str:
    return datetime.now().isoformat(timespec="seconds")


def new_id(prefix: str) -> str:
    return f"{prefix}_{secrets.token_hex(6)}"


def coerce_version(value: Any) -> int:
    try:
        v = int(value)
    except (TypeError, ValueError) as exc:
        raise bad_request(f"base_version 必须是整数, 收到: {value!r}") from exc
    if v < 0:
        raise bad_request("base_version 不能为负数")
    return v


class Store:
    def __init__(self, path: str):
        self.path = path
        if path != ":memory:":
            parent = os.path.dirname(os.path.abspath(path))
            os.makedirs(parent, exist_ok=True)
        self._init_schema()

    # ---- 连接与 schema -------------------------------------------------

    def connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.path, timeout=15, isolation_level=None)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        return conn

    def _init_schema(self) -> None:
        conn = self.connect()
        try:
            conn.execute("PRAGMA journal_mode = WAL")
            conn.execute("PRAGMA synchronous = NORMAL")
            conn.executescript(SCHEMA)
        finally:
            conn.close()

    @contextmanager
    def db(self) -> Iterator[sqlite3.Connection]:
        conn = self.connect()
        try:
            yield conn
        finally:
            conn.close()

    @contextmanager
    def write_tx(self) -> Iterator[sqlite3.Connection]:
        conn = self.connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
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

    # ---- 行映射 --------------------------------------------------------

    @staticmethod
    def _ruler_row(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "name": row["name"],
            "version": row["version"],
            "created_at": row["created_at"],
        }

    @staticmethod
    def _segment_row(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "ruler_id": row["ruler_id"],
            "seq": row["seq"],
            "valid_from": date.fromisoformat(row["valid_from"]),
            "valid_to": date.fromisoformat(row["valid_to"]),
            "coefficient": Decimal(row["coefficient"]),
            "known_on": date.fromisoformat(row["known_on"]),
            "batch_id": row["batch_id"],
            "version_at_apply": row["version_at_apply"],
            "created_at": row["created_at"],
        }

    @staticmethod
    def _reading_row(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "ruler_id": row["ruler_id"],
            "raw_value": Decimal(row["raw_value"]),
            "measured_on": date.fromisoformat(row["measured_on"]),
            "recorded_on": date.fromisoformat(row["recorded_on"]),
            "note": row["note"],
            "created_at": row["created_at"],
        }

    @staticmethod
    def _batch_item_row(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "ord": row["ord"],
            "valid_from": date.fromisoformat(row["valid_from"]),
            "valid_to": date.fromisoformat(row["valid_to"]),
            "coefficient": Decimal(row["coefficient"]),
            "known_on": date.fromisoformat(row["known_on"]),
        }

    def _batch_row(self, row: sqlite3.Row) -> dict[str, Any]:
        batch = {
            "id": row["id"],
            "ruler_id": row["ruler_id"],
            "base_version": row["base_version"],
            "status": row["status"],
            "created_at": row["created_at"],
            "confirmed_at": row["confirmed_at"],
            "preview": json.loads(row["preview_json"]) if row["preview_json"] else None,
            "conflict": json.loads(row["conflict_json"]) if row["conflict_json"] else None,
            "items": [],
        }
        with self.db() as conn:
            item_rows = conn.execute(
                "SELECT * FROM batch_item WHERE batch_id=? ORDER BY ord", (row["id"],)
            ).fetchall()
        batch["items"] = [self._batch_item_row(r) for r in item_rows]
        return batch

    @staticmethod
    def _document_row(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "seq": row["seq"],
            "doc_no": row["doc_no"],
            "reading_id": row["reading_id"],
            "ruler_id": row["ruler_id"],
            "issued_on": date.fromisoformat(row["issued_on"]),
            "raw_value": Decimal(row["raw_value"]),
            "coefficient": Decimal(row["coefficient"]) if row["coefficient"] is not None else None,
            "value": Decimal(row["value"]),
            "status": row["status"],
            "snapshot": json.loads(row["snapshot_json"]),
            "reissue_of": row["reissue_of"],
            "change": json.loads(row["change_json"]) if row["change_json"] else None,
            "created_at": row["created_at"],
        }

    # ---- 尺 ------------------------------------------------------------

    def create_ruler(self, ruler_id: str | None, name: str | None) -> dict[str, Any]:
        if not isinstance(name, str) or not name.strip():
            raise bad_request("name 不能为空")
        name = name.strip()
        if ruler_id is None or ruler_id == "":
            ruler_id = new_id("r")
        elif not isinstance(ruler_id, str) or not RULER_ID_RE.fullmatch(ruler_id):
            raise bad_request(
                "id 只能包含小写字母、数字、下划线、连字符, 且以字母或数字开头(≤40)"
            )
        try:
            with self.write_tx() as conn:
                conn.execute(
                    "INSERT INTO ruler(id, name, version, created_at) VALUES (?, ?, 0, ?)",
                    (ruler_id, name, now_iso()),
                )
        except sqlite3.IntegrityError as exc:
            raise ApiError(409, "ruler_exists", f"标尺 id 已存在: {ruler_id}") from exc
        return self.get_ruler(ruler_id)

    def get_ruler(self, ruler_id: str) -> dict[str, Any]:
        with self.db() as conn:
            row = conn.execute("SELECT * FROM ruler WHERE id=?", (ruler_id,)).fetchone()
        if row is None:
            raise not_found("标尺", ruler_id)
        return self._ruler_row(row)

    def list_rulers(self) -> list[dict[str, Any]]:
        with self.db() as conn:
            rows = conn.execute("SELECT * FROM ruler ORDER BY created_at, id").fetchall()
        return [self._ruler_row(r) for r in rows]

    # ---- 刻度 ----------------------------------------------------------

    def list_segments(self, ruler_id: str) -> list[dict[str, Any]]:
        self.get_ruler(ruler_id)
        with self.db() as conn:
            rows = conn.execute(
                "SELECT * FROM segment WHERE ruler_id=? ORDER BY seq", (ruler_id,)
            ).fetchall()
        return [self._segment_row(r) for r in rows]

    def timeline(self, ruler_id: str, known_on: date | None) -> dict[str, Any]:
        segments = self.list_segments(ruler_id)
        as_of = known_on or date.today()
        intervals = engine.effective_intervals(segments, as_of)
        return {
            "ruler_id": ruler_id,
            "known_on": as_of.isoformat(),
            "intervals": [
                {
                    "valid_from": iv["valid_from"].isoformat(),
                    "valid_to": iv["valid_to"].isoformat(),
                    "coefficient": iv["coefficient"],
                    "source_segment_id": iv["source_segment_id"],
                    "source_known_on": iv["source_known_on"].isoformat(),
                }
                for iv in intervals
            ],
        }

    def resolve(
        self,
        ruler_id: str,
        measured_on: date,
        known_on: date | None,
        raw_value: Decimal | None = None,
    ) -> dict[str, Any]:
        segments = self.list_segments(ruler_id)
        as_of = known_on or date.today()
        raw = raw_value if raw_value is not None else Decimal(1)
        result = engine.interpret(raw, measured_on, segments, as_of)
        return {
            "ruler_id": ruler_id,
            "measured_on": measured_on.isoformat(),
            "known_on": as_of.isoformat(),
            "raw_value": raw_value,
            **result,
        }

    # ---- 原读数 --------------------------------------------------------

    def create_reading(
        self,
        ruler_id: str,
        raw_value: Any,
        measured_on: Any,
        recorded_on: Any = None,
        note: str | None = None,
    ) -> dict[str, Any]:
        self.get_ruler(ruler_id)
        raw = engine.parse_decimal(raw_value, "raw_value")
        measured = engine.parse_date(measured_on, "measured_on")
        recorded = (
            engine.parse_date(recorded_on, "recorded_on")
            if recorded_on is not None and recorded_on != ""
            else date.today()
        )
        reading_id = new_id("rd")
        with self.write_tx() as conn:
            conn.execute(
                """INSERT INTO reading(id, ruler_id, raw_value, measured_on, recorded_on, note, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?)""",
                (
                    reading_id,
                    ruler_id,
                    str(raw),
                    measured.isoformat(),
                    recorded.isoformat(),
                    note,
                    now_iso(),
                ),
            )
        return self.get_reading(reading_id)

    def _get_reading_domain(self, reading_id: str) -> dict[str, Any]:
        with self.db() as conn:
            row = conn.execute("SELECT * FROM reading WHERE id=?", (reading_id,)).fetchone()
        if row is None:
            raise not_found("读数记录", reading_id)
        return self._reading_row(row)

    def get_reading(
        self, reading_id: str, known_on: date | None = None
    ) -> dict[str, Any]:
        reading = self._get_reading_domain(reading_id)
        as_of = known_on or date.today()
        segments = self.list_segments(reading["ruler_id"])
        interpretation = engine.interpret(
            reading["raw_value"], reading["measured_on"], segments, as_of
        )
        docs = self.list_documents(reading_id=reading_id)
        return {
            **reading,
            "as_of": as_of.isoformat(),
            "interpretation": interpretation,
            "documents": [self._document_summary(d) for d in docs],
        }

    def list_readings(self, ruler_id: str | None = None) -> list[dict[str, Any]]:
        if ruler_id is not None:
            self.get_ruler(ruler_id)
        with self.db() as conn:
            if ruler_id:
                rows = conn.execute(
                    "SELECT * FROM reading WHERE ruler_id=? ORDER BY created_at, id",
                    (ruler_id,),
                ).fetchall()
            else:
                rows = conn.execute("SELECT * FROM reading ORDER BY created_at, id").fetchall()
        readings = [self._reading_row(r) for r in rows]
        segments_by_ruler: dict[str, list[dict[str, Any]]] = {}
        today = date.today()
        out = []
        for r in readings:
            segs = segments_by_ruler.setdefault(r["ruler_id"], self.list_segments(r["ruler_id"]))
            interp = engine.interpret(r["raw_value"], r["measured_on"], segs, today)
            out.append({**r, "interpretation": interp})
        return out

    # ---- 更正批次 ------------------------------------------------------

    def preview_corrections(
        self, ruler_id: str, raw_items: list[dict[str, Any]], base_version: Any = None
    ) -> dict[str, Any]:
        ruler = self.get_ruler(ruler_id)
        if not isinstance(raw_items, list) or not raw_items:
            raise bad_request("items 必须是非空数组")
        items = [engine.ScaleItem.from_dict(it, date.today()) for it in raw_items]
        base = ruler["version"] if base_version is None else coerce_version(base_version)
        if base > ruler["version"]:
            raise bad_request(
                f"base_version={base} 大于当前版本 {ruler['version']}, 无法基于未来版本提交"
            )
        segments = self.list_segments(ruler_id)
        readings = self._list_reading_domain(ruler_id)
        return engine.build_preview(segments, readings, items, base, ruler["version"])

    def _list_reading_domain(self, ruler_id: str) -> list[dict[str, Any]]:
        with self.db() as conn:
            rows = conn.execute(
                "SELECT * FROM reading WHERE ruler_id=? ORDER BY created_at, id",
                (ruler_id,),
            ).fetchall()
        return [self._reading_row(r) for r in rows]

    def create_batch(
        self,
        ruler_id: str,
        raw_items: list[dict[str, Any]],
        base_version: Any = None,
    ) -> dict[str, Any]:
        ruler = self.get_ruler(ruler_id)
        if not isinstance(raw_items, list) or not raw_items:
            raise bad_request("items 必须是非空数组")
        items = [engine.ScaleItem.from_dict(it, date.today()) for it in raw_items]
        base = ruler["version"] if base_version is None else coerce_version(base_version)
        if base > ruler["version"]:
            raise bad_request(
                f"base_version={base} 大于当前版本 {ruler['version']}, 无法基于未来版本提交"
            )

        segments = self.list_segments(ruler_id)
        readings = self._list_reading_domain(ruler_id)
        preview = engine.build_preview(segments, readings, items, base, ruler["version"])

        batch_id = new_id("cb")
        created = now_iso()
        with self.write_tx() as conn:
            conn.execute(
                """INSERT INTO correction_batch(id, ruler_id, base_version, status,
                                                preview_json, conflict_json, created_at)
                   VALUES (?, ?, ?, 'pending', ?, NULL, ?)""",
                (batch_id, ruler_id, base, dumps_json(preview), created),
            )
            for ord_i, it in enumerate(items):
                conn.execute(
                    """INSERT INTO batch_item(id, batch_id, ord, valid_from, valid_to,
                                              coefficient, known_on)
                       VALUES (?, ?, ?, ?, ?, ?, ?)""",
                    (
                        new_id("bi"),
                        batch_id,
                        ord_i,
                        it.valid_from.isoformat(),
                        it.valid_to.isoformat(),
                        str(it.coefficient),
                        it.known_on.isoformat(),
                    ),
                )
        return self.get_batch(batch_id)

    def get_batch(self, batch_id: str) -> dict[str, Any]:
        with self.db() as conn:
            row = conn.execute(
                "SELECT * FROM correction_batch WHERE id=?", (batch_id,)
            ).fetchone()
        if row is None:
            raise not_found("更正批次", batch_id)
        return self._batch_row(row)

    def list_batches(self, ruler_id: str | None = None) -> list[dict[str, Any]]:
        if ruler_id is not None:
            self.get_ruler(ruler_id)
        with self.db() as conn:
            if ruler_id:
                rows = conn.execute(
                    "SELECT * FROM correction_batch WHERE ruler_id=? ORDER BY created_at, id",
                    (ruler_id,),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM correction_batch ORDER BY created_at, id"
                ).fetchall()
        return [self._batch_row(r) for r in rows]

    def cancel_batch(self, batch_id: str) -> dict[str, Any]:
        batch = self.get_batch(batch_id)
        if batch["status"] != "pending":
            raise ApiError(
                409,
                "batch_not_cancellable",
                f"批次状态为 {batch['status']}, 只有 pending 批次可以取消",
            )
        with self.write_tx() as conn:
            conn.execute(
                "UPDATE correction_batch SET status='cancelled' WHERE id=?", (batch_id,)
            )
        return self.get_batch(batch_id)

    def confirm_batch(self, batch_id: str) -> dict[str, Any]:
        """确认批次: 冲突则落库为 conflicted 并抛 409; 否则同批插入并推进版本。"""
        conn = self.connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute(
                "SELECT * FROM correction_batch WHERE id=?", (batch_id,)
            ).fetchone()
            if row is None:
                conn.execute("ROLLBACK")
                raise not_found("更正批次", batch_id)

            if row["status"] == "applied":
                conn.execute("COMMIT")
                return self.get_batch(batch_id)
            if row["status"] == "cancelled":
                conn.execute("ROLLBACK")
                raise ApiError(409, "batch_cancelled", "批次已取消, 不能确认")
            if row["status"] == "conflicted":
                conn.execute("COMMIT")
                batch = self.get_batch(batch_id)
                raise ApiError(
                    409,
                    "batch_conflict",
                    "该批次已因与其他更正重叠而判定冲突",
                    details={"batch": batch, **(batch["conflict"] or {})},
                )

            ruler_row = conn.execute(
                "SELECT * FROM ruler WHERE id=?", (row["ruler_id"],)
            ).fetchone()
            current_version = ruler_row["version"]
            base_version = row["base_version"]

            item_rows = conn.execute(
                "SELECT * FROM batch_item WHERE batch_id=? ORDER BY ord", (batch_id,)
            ).fetchall()
            items = [
                engine.ScaleItem(
                    valid_from=date.fromisoformat(r["valid_from"]),
                    valid_to=date.fromisoformat(r["valid_to"]),
                    coefficient=Decimal(r["coefficient"]),
                    known_on=date.fromisoformat(r["known_on"]),
                )
                for r in item_rows
            ]
            seg_rows = conn.execute(
                "SELECT * FROM segment WHERE ruler_id=? ORDER BY seq", (row["ruler_id"],)
            ).fetchall()
            segments = [self._segment_row(r) for r in seg_rows]

            # 只与 base 版本之后*已生效*的刻度比较 —— 与 base 旧区间重叠正是更正的本意。
            concurrent = [
                s for s in segments if (s["version_at_apply"] or 0) > base_version
            ]
            conflicts = engine.find_conflicts(items, concurrent)

            if conflicts:
                payload = {
                    "base_version": base_version,
                    "current_version": current_version,
                    "reason": "overlap_with_concurrent_batch",
                    "message": (
                        "该批次与基于同一旧版本后生效的更正存在测量区间重叠; "
                        "仅先确认的一组生效, 请按冲突范围调整后重新提交"
                    ),
                    "conflict_ranges": engine._conflicts_json(conflicts),
                }
                conn.execute(
                    "UPDATE correction_batch SET status='conflicted', conflict_json=? WHERE id=?",
                    (dumps_json(payload), batch_id),
                )
                conn.execute("COMMIT")
                batch = self.get_batch(batch_id)
                raise ApiError(
                    409,
                    "batch_conflict",
                    payload["message"],
                    details={"batch": batch, **payload},
                )

            max_seq = max((s["seq"] for s in segments), default=0)
            new_version = current_version + 1
            ts = now_iso()
            for i, it in enumerate(items):
                conn.execute(
                    """INSERT INTO segment(id, ruler_id, seq, valid_from, valid_to,
                                           coefficient, known_on, batch_id,
                                           version_at_apply, created_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        new_id("sg"),
                        row["ruler_id"],
                        max_seq + i + 1,
                        it.valid_from.isoformat(),
                        it.valid_to.isoformat(),
                        str(it.coefficient),
                        it.known_on.isoformat(),
                        batch_id,
                        new_version,
                        ts,
                    ),
                )
            conn.execute("UPDATE ruler SET version=? WHERE id=?", (new_version, row["ruler_id"]))
            conn.execute(
                "UPDATE correction_batch SET status='applied', confirmed_at=? WHERE id=?",
                (ts, batch_id),
            )
            conn.execute("COMMIT")
        except ApiError:
            raise
        except Exception:
            try:
                conn.execute("ROLLBACK")
            except sqlite3.Error:
                pass
            raise
        finally:
            conn.close()

        batch = self.get_batch(batch_id)
        new_version = self.get_ruler(batch["ruler_id"])["version"]
        # 附带生效后受影响读数的最新解释, 让确认响应自带核对结果。
        readings = self._list_reading_domain(batch["ruler_id"])
        segments = self.list_segments(batch["ruler_id"])
        touched = []
        for r in readings:
            if any(
                it["valid_from"] <= r["measured_on"] <= it["valid_to"] for it in batch["items"]
            ):
                interp = engine.interpret(r["raw_value"], r["measured_on"], segments)
                touched.append(
                    {
                        "reading_id": r["id"],
                        "raw_value": r["raw_value"],
                        "measured_on": r["measured_on"].isoformat(),
                        "interpretation": interp,
                    }
                )
        return {"batch": batch, "applied_version": new_version, "affected_readings": touched}

    def append_segment(self, ruler_id: str, raw_item: dict[str, Any]) -> dict[str, Any]:
        """直接追加单条刻度(内部走一个立即确认的批次, 审计链一致)。"""
        batch = self.create_batch(ruler_id, [raw_item], base_version=None)
        result = self.confirm_batch(batch["id"])
        bid = batch["id"]
        segments = [s for s in self.list_segments(ruler_id) if s["batch_id"] == bid]
        return {
            "batch": result["batch"],
            "applied_version": result["applied_version"],
            "segments": segments,
            "affected_readings": result["affected_readings"],
        }

    # ---- 签发单据 ------------------------------------------------------

    @staticmethod
    def _segment_snapshot(s: dict[str, Any]) -> dict[str, Any]:
        return {
            "segment_id": s["id"],
            "seq": s["seq"],
            "valid_from": s["valid_from"].isoformat(),
            "valid_to": s["valid_to"].isoformat(),
            "coefficient": str(s["coefficient"]),
            "known_on": s["known_on"].isoformat(),
            "batch_id": s["batch_id"],
            "version_at_apply": s["version_at_apply"],
        }

    def issue_document(
        self,
        reading_id: str,
        issued_on: Any = None,
        reissue_of: str | None = None,
    ) -> dict[str, Any]:
        reading = self._get_reading_domain(reading_id)
        as_of = (
            engine.parse_date(issued_on, "issued_on")
            if issued_on is not None and issued_on != ""
            else date.today()
        )
        segments = self.list_segments(reading["ruler_id"])
        interp = engine.interpret(
            reading["raw_value"], reading["measured_on"], segments, as_of
        )
        used = next(
            (s for s in segments if s["id"] == interp["source_segment_id"]), None
        )
        visible_covering = [
            s
            for s in segments
            if s["valid_from"] <= reading["measured_on"] <= s["valid_to"]
            and s["known_on"] <= as_of
        ]

        with self.write_tx() as conn:
            prev = None
            if reissue_of:
                prow = conn.execute(
                    "SELECT * FROM document WHERE doc_no=?", (reissue_of,)
                ).fetchone()
                if prow is None:
                    raise not_found("原签发单据", reissue_of)
                if prow["reading_id"] != reading_id:
                    raise bad_request("reissue_of 指向的单据不属于该读数记录")
                prev = self._document_row(prow)
            else:
                prow = conn.execute(
                    "SELECT * FROM document WHERE reading_id=? ORDER BY seq DESC LIMIT 1",
                    (reading_id,),
                ).fetchone()
                if prow is not None:
                    prev = self._document_row(prow)

            seq = conn.execute("SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM document").fetchone()["n"]
            doc_no = f"DOC-{as_of.strftime('%Y%m%d')}-{seq:04d}"

            change = None
            if prev is not None:
                delta = interp["value"] - prev["value"]
                change = {
                    "kind": "reissue",
                    "previous_doc_no": prev["doc_no"],
                    "previous_issued_on": prev["issued_on"].isoformat(),
                    "previous_status": prev["status"],
                    "previous_coefficient": str(prev["coefficient"])
                    if prev["coefficient"] is not None
                    else None,
                    "previous_value": str(prev["value"]),
                    "new_coefficient": str(interp["coefficient"])
                    if interp["coefficient"] is not None
                    else None,
                    "new_value": str(interp["value"]),
                    "delta": str(delta),
                    "coefficient_changed": prev["coefficient"] != interp["coefficient"],
                }

            snapshot = {
                "reading_id": reading_id,
                "ruler_id": reading["ruler_id"],
                "ruler_name": self.get_ruler(reading["ruler_id"])["name"],
                "raw_value": str(reading["raw_value"]),
                "measured_on": reading["measured_on"].isoformat(),
                "recorded_on": reading["recorded_on"].isoformat(),
                "issued_on": as_of.isoformat(),
                "interpretation": {
                    "status": interp["status"],
                    "coefficient": str(interp["coefficient"])
                    if interp["coefficient"] is not None
                    else None,
                    "value": str(interp["value"]),
                    "source_segment_id": interp["source_segment_id"],
                },
                "used_segment": self._segment_snapshot(used) if used else None,
                "visible_candidate_segments": [
                    self._segment_snapshot(s) for s in visible_covering
                ],
                "note": reading["note"],
            }

            conn.execute(
                """INSERT INTO document(seq, doc_no, reading_id, ruler_id, issued_on,
                                        raw_value, coefficient, value, status,
                                        snapshot_json, reissue_of, change_json, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    seq,
                    doc_no,
                    reading_id,
                    reading["ruler_id"],
                    as_of.isoformat(),
                    str(reading["raw_value"]),
                    str(interp["coefficient"]) if interp["coefficient"] is not None else None,
                    str(interp["value"]),
                    interp["status"],
                    dumps_json(snapshot),
                    prev["doc_no"] if prev else None,
                    dumps_json(change) if change else None,
                    now_iso(),
                ),
            )
        return self.get_document(doc_no)

    def get_document(self, doc_no: str) -> dict[str, Any]:
        with self.db() as conn:
            row = conn.execute(
                "SELECT * FROM document WHERE doc_no=?", (doc_no,)
            ).fetchone()
        if row is None:
            raise not_found("签发单据", doc_no)
        return self._document_row(row)

    def list_documents(self, reading_id: str | None = None) -> list[dict[str, Any]]:
        with self.db() as conn:
            if reading_id:
                rows = conn.execute(
                    "SELECT * FROM document WHERE reading_id=? ORDER BY seq", (reading_id,)
                ).fetchall()
            else:
                rows = conn.execute("SELECT * FROM document ORDER BY seq").fetchall()
        return [self._document_row(r) for r in rows]

    @staticmethod
    def _document_summary(d: dict[str, Any]) -> dict[str, Any]:
        return {
            "doc_no": d["doc_no"],
            "seq": d["seq"],
            "issued_on": d["issued_on"].isoformat(),
            "status": d["status"],
            "coefficient": d["coefficient"],
            "value": d["value"],
            "reissue_of": d["reissue_of"],
            "change": d["change"],
        }
