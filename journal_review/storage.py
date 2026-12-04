"""SQLite 数据访问层。

关键并发保证都在 :meth:`Store.claim_fragment` 与
:meth:`Store.submit_decision` 中：事务以 ``BEGIN IMMEDIATE`` 开始，
“读状态 → 判定 → 写结果”在同一把写锁内完成；``decisions.submission_id``
的 UNIQUE 约束是提交编号防重复的最后一道硬保证。
"""

from __future__ import annotations

import json
import uuid
from contextlib import contextmanager
from datetime import datetime
from typing import Any, Iterator

from .db import connect, init_db


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def new_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:12]}"


def _row_to_dict(row: Any) -> dict[str, Any] | None:
    return dict(row) if row is not None else None


class Store:
    def __init__(self, db_path: str):
        self.db_path = db_path
        init_db(db_path)
        self.conn = connect(db_path)

    def close(self) -> None:
        try:
            self.conn.close()
        except Exception:
            pass

    def __enter__(self) -> "Store":
        return self

    def __exit__(self, exc_type, exc, tb) -> None:
        self.close()

    @contextmanager
    def tx(self) -> Iterator[Any]:
        """显式立即写事务；异常回滚。"""
        conn = self.conn
        conn.execute("BEGIN IMMEDIATE")
        try:
            yield conn
            conn.execute("COMMIT")
        except Exception:
            conn.execute("ROLLBACK")
            raise

    # ------------------------------------------------------------------
    # 文章 / 版本 / 段落
    # ------------------------------------------------------------------
    def create_article(self, article_id: str, title: str,
                       created_at: str | None = None) -> dict[str, Any]:
        ts = created_at or now_iso()
        with self.tx() as c:
            c.execute(
                "INSERT INTO articles(article_id, title, created_at) VALUES (?,?,?)",
                (article_id, title, ts),
            )
        return self.get_article(article_id)  # type: ignore[return-value]

    def get_article(self, article_id: str) -> dict[str, Any] | None:
        return _row_to_dict(
            self.conn.execute(
                "SELECT * FROM articles WHERE article_id=?", (article_id,)
            ).fetchone()
        )

    def list_articles(self) -> list[dict[str, Any]]:
        return [dict(r) for r in self.conn.execute(
            "SELECT * FROM articles ORDER BY created_at, article_id"
        ).fetchall()]

    def create_version(self, article_id: str, version_id: str, seq: int,
                        label: str, paragraphs: list[dict[str, Any]],
                        note: str | None = None,
                        created_at: str | None = None) -> dict[str, Any]:
        ts = created_at or now_iso()
        with self.tx() as c:
            c.execute(
                "INSERT INTO versions(version_id, article_id, seq, label, note, created_at)"
                " VALUES (?,?,?,?,?,?)",
                (version_id, article_id, seq, label, note, ts),
            )
            c.executemany(
                "INSERT INTO paragraphs(version_id, pid, ord, text) VALUES (?,?,?,?)",
                [(version_id, p["pid"], int(p["ord"]), p["text"]) for p in paragraphs],
            )
        return self.get_version(version_id)  # type: ignore[return-value]

    def get_version(self, version_id: str) -> dict[str, Any] | None:
        return _row_to_dict(
            self.conn.execute(
                "SELECT * FROM versions WHERE version_id=?", (version_id,)
            ).fetchone()
        )

    def list_versions(self, article_id: str) -> list[dict[str, Any]]:
        return [dict(r) for r in self.conn.execute(
            "SELECT * FROM versions WHERE article_id=? ORDER BY seq", (article_id,)
        ).fetchall()]

    def latest_version(self, article_id: str) -> dict[str, Any] | None:
        return _row_to_dict(
            self.conn.execute(
                "SELECT * FROM versions WHERE article_id=? ORDER BY seq DESC LIMIT 1",
                (article_id,),
            ).fetchone()
        )

    def get_paragraphs(self, version_id: str) -> list[dict[str, Any]]:
        return [dict(r) for r in self.conn.execute(
            "SELECT pid, ord, text FROM paragraphs WHERE version_id=? ORDER BY ord",
            (version_id,),
        ).fetchall()]

    # ------------------------------------------------------------------
    # 审校记录与意见
    # ------------------------------------------------------------------
    def create_review(self, review_id: str, article_id: str, version_id: str,
                      reviewer: str, display_name: str,
                      status: str = "draft", created_at: str | None = None) -> dict[str, Any]:
        ts = created_at or now_iso()
        with self.tx() as c:
            c.execute(
                "INSERT INTO reviews(review_id, article_id, version_id, reviewer,"
                " display_name, status, created_at) VALUES (?,?,?,?,?,?,?)",
                (review_id, article_id, version_id, reviewer, display_name, status, ts),
            )
        return self.get_review(review_id)  # type: ignore[return-value]

    def get_review(self, review_id: str) -> dict[str, Any] | None:
        return _row_to_dict(
            self.conn.execute("SELECT * FROM reviews WHERE review_id=?", (review_id,)).fetchone()
        )

    def list_reviews(self, version_id: str | None = None,
                     article_id: str | None = None) -> list[dict[str, Any]]:
        sql = ("SELECT r.*, v.article_id FROM reviews r"
               " JOIN versions v ON v.version_id=r.version_id WHERE 1=1")
        params: list[Any] = []
        if version_id:
            sql += " AND r.version_id=?"
            params.append(version_id)
        if article_id:
            sql += " AND v.article_id=?"
            params.append(article_id)
        sql += " ORDER BY r.version_id, r.reviewer"
        return [dict(r) for r in self.conn.execute(sql, params).fetchall()]

    def submit_review(self, review_id: str, submitted_at: str | None = None) -> dict[str, Any]:
        ts = submitted_at or now_iso()
        with self.tx() as c:
            cur = c.execute(
                "UPDATE reviews SET status='submitted', submitted_at=?"
                " WHERE review_id=? AND status='draft'",
                (ts, review_id),
            )
            if cur.rowcount == 0:
                raise ValueError(f"审校记录 {review_id} 不存在或已交回")
        return self.get_review(review_id)  # type: ignore[return-value]

    def add_annotation(self, *, annotation_id: str, review_id: str, version_id: str,
                       pid: str, kind: str, start: int | None = None,
                       end: int | None = None, anchor: str | None = None,
                       proposed: str | None = None, note: str | None = None,
                       created_at: str | None = None) -> dict[str, Any]:
        ts = created_at or now_iso()
        with self.tx() as c:
            c.execute(
                "INSERT INTO annotations(annotation_id, review_id, version_id, pid, kind,"
                " start, end, anchor, proposed, note, created_at)"
                " VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                (annotation_id, review_id, version_id, pid, kind, start, end,
                 anchor, proposed, note, ts),
            )
        return self.get_annotation(annotation_id)  # type: ignore[return-value]

    def get_annotation(self, annotation_id: str) -> dict[str, Any] | None:
        return _row_to_dict(
            self.conn.execute(
                "SELECT * FROM annotations WHERE annotation_id=?", (annotation_id,)
            ).fetchone()
        )

    def list_annotations(self, review_id: str | None = None) -> list[dict[str, Any]]:
        if review_id:
            rows = self.conn.execute(
                "SELECT * FROM annotations WHERE review_id=? ORDER BY annotation_id",
                (review_id,),
            ).fetchall()
        else:
            rows = self.conn.execute(
                "SELECT * FROM annotations ORDER BY version_id, pid, annotation_id"
            ).fetchall()
        return [dict(r) for r in rows]

    def comparison_annotations(self, version_id: str) -> list[dict[str, Any]]:
        """比对可见的意见：只来自已交回（submitted）的审校记录。

        草稿意见即使属于同一版本也不参与分发；草稿意见的 version_id
        始终停在它创建时的原版。
        """
        rows = self.conn.execute(
            "SELECT a.*, r.reviewer AS reviewer, r.display_name AS reviewer_name,"
            " r.status AS review_status"
            " FROM annotations a"
            " JOIN reviews r ON r.review_id = a.review_id"
            " WHERE a.version_id=? AND r.status='submitted'"
            " ORDER BY a.pid, a.annotation_id",
            (version_id,),
        ).fetchall()
        return [dict(r) for r in rows]

    def submitted_review_count(self, version_id: str) -> int:
        return int(self.conn.execute(
            "SELECT COUNT(*) FROM reviews WHERE version_id=? AND status='submitted'",
            (version_id,),
        ).fetchone()[0])

    # ------------------------------------------------------------------
    # 冲突片段
    # ------------------------------------------------------------------
    def upsert_fragment(self, *, fragment_id: str, version_id: str, pid: str,
                        cluster_key: str, reason_code: str, reason: str,
                        annotation_ids: list[str],
                        created_at: str | None = None) -> tuple[dict[str, Any], bool]:
        """插入新片段；同 (version, cluster_key) 已存在则保留原状态。

        返回 (片段, 是否新建)。重复分发不会覆盖已领取/已裁决的片段。
        """
        ts = created_at or now_iso()
        with self.tx() as c:
            cur = c.execute(
                "INSERT INTO fragments(fragment_id, version_id, pid, cluster_key,"
                " reason_code, reason, annotation_ids, status, created_at)"
                " VALUES (?,?,?,?,?,?,?, 'pending', ?)"
                " ON CONFLICT(version_id, cluster_key) DO NOTHING",
                (fragment_id, version_id, pid, cluster_key, reason_code, reason,
                 json.dumps(annotation_ids, ensure_ascii=False), ts),
            )
            created = cur.rowcount == 1
        return self.get_fragment(fragment_id) or {}, created  # type: ignore[return-value]

    def list_fragments(self, article_id: str | None = None,
                       version_id: str | None = None,
                       status: str | None = None) -> list[dict[str, Any]]:
        sql = ("SELECT f.* FROM fragments f"
               " JOIN versions v ON v.version_id=f.version_id WHERE 1=1")
        params: list[Any] = []
        if article_id:
            sql += " AND v.article_id=?"
            params.append(article_id)
        if version_id:
            sql += " AND f.version_id=?"
            params.append(version_id)
        if status:
            sql += " AND f.status=?"
            params.append(status)
        sql += " ORDER BY f.version_id, f.pid, f.fragment_id"
        return [self._fragment_with_refs(dict(r))
                for r in self.conn.execute(sql, params).fetchall()]

    def get_fragment(self, fragment_id: str) -> dict[str, Any] | None:
        row = self.conn.execute(
            "SELECT * FROM fragments WHERE fragment_id=?", (fragment_id,)
        ).fetchone()
        return self._fragment_with_refs(dict(row)) if row else None

    def _fragment_with_refs(self, f: dict[str, Any]) -> dict[str, Any]:
        f["annotation_ids"] = json.loads(f.get("annotation_ids") or "[]")
        anns = []
        for aid in f["annotation_ids"]:
            row = self.conn.execute(
                "SELECT a.*, r.reviewer AS reviewer, r.display_name AS reviewer_name,"
                " r.status AS review_status"
                " FROM annotations a JOIN reviews r ON r.review_id=a.review_id"
                " WHERE a.annotation_id=?",
                (aid,),
            ).fetchone()
            if row:
                anns.append(dict(row))
        f["annotations"] = anns
        f["decision"] = self.get_decision_for_fragment(f["fragment_id"])
        return f

    def get_decision_for_fragment(self, fragment_id: str) -> dict[str, Any] | None:
        row = self.conn.execute(
            "SELECT * FROM decisions WHERE fragment_id=? ORDER BY created_at LIMIT 1",
            (fragment_id,),
        ).fetchone()
        return self._decision_dict(dict(row)) if row else None

    def get_decision_by_submission(self, submission_id: str) -> dict[str, Any] | None:
        row = self.conn.execute(
            "SELECT * FROM decisions WHERE submission_id=?", (submission_id,)
        ).fetchone()
        return self._decision_dict(dict(row)) if row else None

    def list_decisions(self, fragment_id: str | None = None) -> list[dict[str, Any]]:
        if fragment_id:
            rows = self.conn.execute(
                "SELECT * FROM decisions WHERE fragment_id=? ORDER BY created_at",
                (fragment_id,),
            ).fetchall()
        else:
            rows = self.conn.execute(
                "SELECT * FROM decisions ORDER BY created_at"
            ).fetchall()
        return [self._decision_dict(dict(r)) for r in rows]

    @staticmethod
    def _decision_dict(d: dict[str, Any]) -> dict[str, Any]:
        d["payload"] = json.loads(d.get("payload") or "{}")
        return d

    # ------------------------------------------------------------------
    # 领取（乐观占位）与裁决提交（提交编号防重 + 状态条件更新）
    # ------------------------------------------------------------------
    def claim_fragment(self, fragment_id: str, actor: str) -> dict[str, Any]:
        """领取待裁决片段。

        只有 ``pending`` 能被领取；已被他人领取返回 ``already_claimed``；
        已裁决返回 ``already_decided``。同一演示身份重复领取视为续领。
        """
        with self.tx() as c:
            row = c.execute(
                "SELECT * FROM fragments WHERE fragment_id=?", (fragment_id,)
            ).fetchone()
            if row is None:
                raise KeyError(f"片段不存在: {fragment_id}")
            f = dict(row)
            if f["status"] == "decided":
                return {
                    "accepted": False,
                    "outcome": "already_decided",
                    "actor": actor,
                    "fragment": self.get_fragment(fragment_id),
                }
            if f["status"] == "claimed" and f["claimed_by"] != actor:
                return {
                    "accepted": False,
                    "outcome": "already_claimed",
                    "actor": actor,
                    "fragment": self.get_fragment(fragment_id),
                }
            token = uuid.uuid4().hex
            ts = now_iso()
            c.execute(
                "UPDATE fragments SET status='claimed', claimed_by=?, claim_token=?,"
                " claimed_at=? WHERE fragment_id=?",
                (actor, token, ts, fragment_id),
            )
            f.update(status="claimed", claimed_by=actor, claim_token=token, claimed_at=ts)
            return {
                "accepted": True,
                "outcome": "claimed",
                "actor": actor,
                "claim_token": token,
                "fragment": self._fragment_with_refs(f),
            }

    def submit_decision(self, *, fragment_id: str, actor: str,
                        submission_id: str, choice: str,
                        selected_annotation_id: str | None = None,
                        payload: dict[str, Any] | None = None,
                        rationale: str | None = None) -> dict[str, Any]:
        """原子提交裁决结果。

        三种返回：
        - ``accepted``            ：本提交成为该片段唯一决定；
        - ``idempotent_replay``   ：同一提交编号重放，返回原决定，不新增；
        - ``already_decided``     ：片段已被别人决定，返回已有决定。
        """
        payload_json = json.dumps(payload or {}, ensure_ascii=False)
        with self.tx() as c:
            dup = c.execute(
                "SELECT * FROM decisions WHERE submission_id=?", (submission_id,)
            ).fetchone()
            if dup is not None:
                decision = self._decision_dict(dict(dup))
                return {
                    "accepted": True,
                    "outcome": "duplicate_submission",
                    "idempotent_replay": True,
                    "actor": actor,
                    "decision": decision,
                    "fragment": self.get_fragment(fragment_id),
                }

            frow = c.execute(
                "SELECT * FROM fragments WHERE fragment_id=?", (fragment_id,)
            ).fetchone()
            if frow is None:
                raise KeyError(f"片段不存在: {fragment_id}")
            f = dict(frow)
            if f["status"] == "decided":
                drow = c.execute(
                    "SELECT * FROM decisions WHERE fragment_id=?"
                    " ORDER BY created_at LIMIT 1",
                    (fragment_id,),
                ).fetchone()
                return {
                    "accepted": False,
                    "outcome": "already_decided",
                    "idempotent_replay": False,
                    "actor": actor,
                    "decision": self._decision_dict(dict(drow)),
                    "fragment": self._fragment_with_refs(f),
                }

            decision_id = new_id("dec")
            ts = now_iso()
            c.execute(
                "INSERT INTO decisions(decision_id, submission_id, fragment_id, actor,"
                " choice, selected_annotation_id, payload, rationale, created_at)"
                " VALUES (?,?,?,?,?,?,?,?,?)",
                (decision_id, submission_id, fragment_id, actor, choice,
                 selected_annotation_id, payload_json, rationale, ts),
            )
            c.execute(
                "UPDATE fragments SET status='decided', decided_by=?, decided_at=?,"
                " decision_id=? WHERE fragment_id=?",
                (actor, ts, decision_id, fragment_id),
            )
            drow = c.execute(
                "SELECT * FROM decisions WHERE decision_id=?", (decision_id,)
            ).fetchone()
            f.update(status="decided", decided_by=actor, decided_at=ts,
                     decision_id=decision_id)
            return {
                "accepted": True,
                "outcome": "accepted",
                "idempotent_replay": False,
                "actor": actor,
                "decision": self._decision_dict(dict(drow)),
                "fragment": self._fragment_with_refs(f),
            }

    # ------------------------------------------------------------------
    # 合并落库
    # ------------------------------------------------------------------
    def record_plan_run(self, run_id: str, article_id: str, source_version_id: str,
                        target_version_id: str, summary: dict[str, Any],
                        created_at: str | None = None) -> None:
        with self.tx() as c:
            c.execute(
                "INSERT INTO plan_runs(run_id, article_id, source_version_id,"
                " target_version_id, created_at, summary) VALUES (?,?,?,?,?,?)",
                (run_id, article_id, source_version_id, target_version_id,
                 created_at or now_iso(), json.dumps(summary, ensure_ascii=False)),
            )

    def commit_merged_version(self, *, article_id: str, run_id: str,
                               source_version_id: str, target_version_id: str,
                               new_version_id: str, seq: int, label: str,
                               note: str | None, paragraphs: list[dict[str, Any]],
                               audits: list[dict[str, Any]]) -> None:
        """在一个事务里写入合并新版本、段落与逐项处置留痕。"""
        ts = now_iso()
        with self.tx() as c:
            c.execute(
                "INSERT INTO versions(version_id, article_id, seq, label, note, created_at)"
                " VALUES (?,?,?,?,?,?)",
                (new_version_id, article_id, seq, label, note, ts),
            )
            c.executemany(
                "INSERT INTO paragraphs(version_id, pid, ord, text) VALUES (?,?,?,?)",
                [(new_version_id, p["pid"], int(p["ord"]), p["text"]) for p in paragraphs],
            )
            c.executemany(
                "INSERT INTO applied_items(apply_id, run_id, article_id, source_version_id,"
                " target_version_id, item_key, pid, provenance, annotation_ids,"
                " fragment_id, decision_id, status, detail, applied_at)"
                " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                [
                    (
                        new_id("apply"), run_id, article_id, source_version_id,
                        new_version_id, a["item_key"], a["pid"], a["provenance"],
                        json.dumps(a.get("annotation_ids", []), ensure_ascii=False),
                        a.get("fragment_id"), a.get("decision_id"),
                        a["status"], a.get("detail"), ts,
                    )
                    for a in audits
                ],
            )

    def list_applied_items(self, article_id: str | None = None) -> list[dict[str, Any]]:
        sql = "SELECT * FROM applied_items"
        params: list[Any] = []
        if article_id:
            sql += " WHERE article_id=?"
            params.append(article_id)
        sql += " ORDER BY applied_at, apply_id"
        rows = self.conn.execute(sql, params).fetchall()
        result = []
        for r in rows:
            d = dict(r)
            d["annotation_ids"] = json.loads(d["annotation_ids"] or "[]")
            result.append(d)
        return result
