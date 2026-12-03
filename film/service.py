"""业务编排：把领域规则与 SQLite 持久化组合成查询/更正用例。

关键语义：
- 每个公布批次保存当时的完整状态快照，``?batch=B1`` 永远返回 B1 确认时的记录，
  正在用旧批注索引的人不需要迁移到新版本。
- 更正单先 ``create_correction``（自动预览受影响页，绝不改已公布状态），
  再由 ``confirm_correction`` 一次确认；确认在锁内完成“读头批次→冲突判定→
  应用→落批次”，重复确认同一更正单幂等返回原批次。
- 更正单基于旧批次、且与头批次之后的改动落在同一册页/帧上时，确认被拒绝并
  返回 409 冲突报告：后提交者能看到哪一页已被谁、在哪个批次改过；
  该矛盾更正与报告作为 conflict 记录永久保留，不抹掉任何一方线索。
"""

from __future__ import annotations

import copy
import threading
from typing import Any

from . import state as dom
from .store import Store


class FilmService:
    def __init__(self, db_path: str | None = None, store: Store | None = None):
        self.store = store or Store(db_path)
        self._write_lock = threading.RLock()

    def close(self) -> None:
        self.store.close()

    # ------------------------------------------------------------- 查询用例
    def health(self) -> dict[str, Any]:
        head = self.store.head_batch()
        return {
            "ok": True,
            "service": "film-index",
            "fictional": True,
            "db_path": str(self.store.db_path),
            "head_batch": head["batch_id"],
            "head_label": head["label"],
            "batch_count": len(self.store.list_batches()),
        }

    def list_books(self) -> list[dict[str, Any]]:
        return self.state_for("head")["books"]

    def list_reels(self, batch: str = "head") -> list[dict[str, Any]]:
        st = self.state_for(batch)
        return [
            {
                **r,
                "segments": [s for s in st["segments"] if s["reel_id"] == r["reel_id"]],
            }
            for r in st["reels"]
        ]

    def state_for(self, batch_ref: str) -> dict[str, Any]:
        batch = self._resolve_batch(batch_ref)
        return copy.deepcopy(batch["snapshot"])

    def _resolve_batch(self, batch_ref: str | None) -> dict[str, Any]:
        ref = batch_ref or "head"
        if ref in ("head", "latest", "current"):
            return self.store.head_batch()
        batch = self.store.get_batch(ref)
        if batch is None:
            raise dom.NotFoundError(
                f"公布批次不存在：{ref}（可用批次：{[b['batch_id'] for b in self.store.list_batches()]}）"
            )
        return batch

    def batch_info(self, batch_ref: str) -> dict[str, Any]:
        b = self._resolve_batch(batch_ref)
        return {
            k: v
            for k, v in b.items()
            if k not in ("snapshot",)
        } | {
            "preference_index": b["snapshot"].get("preferences", {}),
            "missing_frame_count": len(dom.missing_records(b["snapshot"])),
        }

    def list_batches(self) -> list[dict[str, Any]]:
        return [
            {
                "batch_id": b["batch_id"],
                "seq": b["seq"],
                "parent_id": b["parent_id"],
                "based_on": b["based_on"],
                "label": b["label"],
                "submitter": b["submitter"],
                "summary": b["summary"],
                "published_at": b["published_at"],
                "baseline": b["baseline"],
                "op_count": len(b["ops"]),
            }
            for b in self.store.list_batches()
        ]

    def page_lookup(self, book_id: str, page: int, batch: str = "head") -> dict[str, Any]:
        b = self._resolve_batch(batch)
        st = b["snapshot"]
        if book_id not in dom.book_map(st):
            raise dom.NotFoundError(f"册号不存在：{book_id}")
        if not (1 <= int(page) <= int(dom.book_map(st)[book_id]["page_total"])):
            raise dom.NotFoundError(
                f"{book_id} 册内页码范围为 1–{dom.book_map(st)[book_id]['page_total']}，"
                f"请求页 {page} 越界"
            )
        view = dom.page_view(st, book_id, int(page))
        view["batch"] = self._batch_ref(b)
        # 当前仍未裁决的冲突是“现行线索”，单独标注，不混入任何历史批次快照。
        view["open_conflicts"] = self.store.list_conflicts(view["page_key"])
        return view

    def frame_lookup(self, reel_id: str, frame: int, batch: str = "head") -> dict[str, Any]:
        b = self._resolve_batch(batch)
        view = dom.frame_view(b["snapshot"], reel_id, int(frame))
        view["batch"] = self._batch_ref(b)
        return view

    def missing_list(self, batch: str = "head") -> dict[str, Any]:
        b = self._resolve_batch(batch)
        records = dom.missing_records(b["snapshot"])
        return {
            "batch": self._batch_ref(b),
            "count": len(records),
            "records": records,
            "note": "缺段/缺帧只标记状态，帧位与旧抄找编号均保留；按卷加帧、按册加页都能查到。",
        }

    @staticmethod
    def _batch_ref(b: dict[str, Any]) -> dict[str, Any]:
        return {
            "batch_id": b["batch_id"],
            "label": b["label"],
            "published_at": b["published_at"],
            "submitter": b["submitter"],
        }

    # ------------------------------------------------------------- 更正流程
    def create_correction(
        self,
        *,
        submitter: str,
        title: str,
        ops: list[dict[str, Any]],
        base_batch_id: str | None = None,
    ) -> dict[str, Any]:
        if not submitter or not str(submitter).strip():
            raise dom.DomainError("更正必须填写提交人（用于冲突时识别后提交者）")
        if not title or not str(title).strip():
            raise dom.DomainError("更正必须填写标题/事由")
        if not isinstance(ops, list) or not ops:
            raise dom.DomainError("更正至少包含一个操作（ops）")

        head = self.store.head_batch()
        base_id = base_batch_id or head["batch_id"]
        base_batch = self.store.get_batch(base_id)
        if base_batch is None:
            raise dom.NotFoundError(f"作为基准的公布批次不存在：{base_id}")

        # 先在基准快照上做一次完整推演；非法操作在这里直接 400，不落库。
        preview = dom.build_preview(base_batch["snapshot"], ops)
        if not preview["has_effect"]:
            raise dom.DomainError("更正操作没有产生任何状态变化，请检查 ops")

        cid = self.store.next_correction_id()
        corr = self.store.insert_correction(
            correction_id=cid,
            submitter=submitter.strip(),
            title=title.strip(),
            base_batch_id=base_id,
            ops=ops,
            preview=preview,
        )
        return self._correction_with_preview(corr, preview)

    def preview_correction(self, correction_id: str, base_batch_id: str | None = None) -> dict[str, Any]:
        corr = self.store.get_correction(correction_id)
        if corr is None:
            raise dom.NotFoundError(f"更正单不存在：{correction_id}")
        base_id = base_batch_id or corr["base_batch_id"]
        base_batch = self.store.get_batch(base_id)
        if base_batch is None:
            raise dom.NotFoundError(f"作为预览基准的批次不存在：{base_id}")
        preview = dom.build_preview(base_batch["snapshot"], corr["ops"])
        self.store.update_correction_preview(correction_id, preview)
        return {"correction_id": correction_id, "base_batch_id": base_id, "preview": preview}

    def confirm_correction(self, correction_id: str) -> dict[str, Any]:
        """一次确认：冲突则拒并留存；否则发布新批次。"""
        with self._write_lock:
            corr = self.store.get_correction(correction_id)
            if corr is None:
                raise dom.NotFoundError(f"更正单不存在：{correction_id}")

            # 幂等：已确认的更正重复提交，直接返回当时产生的批次，不重复发布。
            if corr["status"] == "confirmed" and corr["result_batch_id"]:
                batch = self.store.get_batch(corr["result_batch_id"])
                return {"correction": corr, "batch": batch, "idempotent": True}
            if corr["status"] == "conflicted":
                raise dom.ConflictError(
                    f"更正单 {correction_id} 已因与已公布批次冲突被拒绝并留存，"
                    "请基于最新批次重新预览后再提交",
                    corr["conflict"] or {},
                )

            head = self.store.head_batch()
            report = self._build_conflict_report(corr, head)
            if report is not None:
                self.store.mark_correction_conflicted(correction_id, report)
                page_key = report["overlap_pages"][0] if report.get("overlap_pages") else None
                self.store.insert_conflict(
                    conflict_id=self.store.next_conflict_id(),
                    page_key=page_key,
                    kind="contradictory_correction",
                    submitter=corr["submitter"],
                    correction_id=correction_id,
                    claim=corr["title"],
                    report=report,
                )
                raise dom.ConflictError(
                    f"更正 {correction_id} 与已公布批次 {head['batch_id']} 的改动冲突："
                    f"受影响页 {report.get('overlap_pages')} 已被其他提交者改过",
                    report,
                )

            # 无冲突（基准就是头批次，或旧基准的改动与本更正不重叠）：
            # 在头批次快照上顺序应用 ops，生成不可变新批次。
            snapshot = copy.deepcopy(head["snapshot"])
            descriptions = dom.apply_ops(snapshot, corr["ops"])

            seq = self.store.next_batch_seq()
            batch_id = f"B{seq}"
            summary = f"由更正单 {correction_id}（{corr['submitter']}）确认发布：" + "；".join(descriptions)
            batch = self.store.insert_batch(
                batch_id=batch_id,
                seq=seq,
                parent_id=head["batch_id"],
                based_on=corr["base_batch_id"],
                label=f"{batch_id} · {corr['title'][:28]}",
                submitter=corr["submitter"],
                summary=summary,
                ops=corr["ops"],
                snapshot=snapshot,
            )
            self.store.mark_correction_confirmed(correction_id, batch_id)
            fresh = self.store.get_correction(correction_id)
            self.store.event("correction_confirmed", {
                "correction_id": correction_id, "batch_id": batch_id,
                "submitter": corr["submitter"],
            })
            return {"correction": fresh, "batch": batch, "idempotent": False}

    def _build_conflict_report(
        self, corr: dict[str, Any], head: dict[str, Any]
    ) -> dict[str, Any] | None:
        """若更正基准落后于头批次且改动页重叠，构造“后提交者可见”的冲突报告。"""
        base_id = corr["base_batch_id"]
        if base_id == head["batch_id"]:
            return None
        base_batch = self.store.get_batch(base_id)
        if base_batch is None:
            raise dom.DomainError(f"更正基准批次 {base_id} 已不存在，无法判定冲突")

        touched = dom.touched_page_keys(corr["ops"], base_batch["snapshot"])
        already_changed: list[dict[str, Any]] = []

        for b in self.store.batches_after(base_id):
            parent = self.store.get_batch(b["parent_id"]) if b["parent_id"] else None
            prev_snapshot = parent["snapshot"] if parent else base_batch["snapshot"]
            page_diffs = dom.diff_snapshots(prev_snapshot, b["snapshot"])
            overlapping = [d for d in page_diffs if d["page_key"] in touched]
            if not overlapping:
                continue
            already_changed.append(
                {
                    "batch_id": b["batch_id"],
                    "label": b["label"],
                    "submitter": b["submitter"],
                    "published_at": b["published_at"],
                    "summary": b["summary"],
                    "pages": [
                        {
                            "book_id": d["book_id"],
                            "page": d["page"],
                            "page_key": d["page_key"],
                            "lines": d["lines"],
                            "changes": [
                                {k: ch[k] for k in ("field", "label", "before", "after", "lines")}
                                for ch in d["changes"]
                            ],
                        }
                        for d in overlapping
                    ],
                }
            )

        if not already_changed:
            return None
        overlap_pages = sorted({p["page_key"] for item in already_changed for p in item["pages"]})
        return {
            "reason": "base_batch_stale_with_overlap",
            "message": (
                f"该更正基于 {base_id} 预览，而当前已公布头批次是 {head['batch_id']}；"
                "双方改动落在同一册页，按规则不自动覆盖，请查看下列已被改过的页并保留冲突。"
            ),
            "correction_id": corr["correction_id"],
            "submitter": corr["submitter"],
            "title": corr["title"],
            "base_batch_id": base_id,
            "current_head": head["batch_id"],
            "overlap_pages": overlap_pages,
            "already_changed": already_changed,
        }

    # ------------------------------------------------------------- 记录查询
    def list_corrections(self) -> list[dict[str, Any]]:
        return self.store.list_corrections()

    def get_correction(self, cid: str) -> dict[str, Any]:
        corr = self.store.get_correction(cid)
        if corr is None:
            raise dom.NotFoundError(f"更正单不存在：{cid}")
        return corr

    def list_conflicts(self) -> list[dict[str, Any]]:
        return self.store.list_conflicts()

    def list_events(self, limit: int = 100) -> list[dict[str, Any]]:
        return self.store.list_events(limit)

    @staticmethod
    def _correction_with_preview(corr: dict[str, Any], preview: dict[str, Any]) -> dict[str, Any]:
        out = dict(corr)
        out["preview"] = preview
        return out
