"""领域服务：提案、审批冲突、发布冻结与版本追溯。

关键约定
========
* 段落地址 = (语言, 稳定编号 seg_id)，两边文字长度不要求一致。
* 每段带单调递增 version，只有文本真正变化时才 +1。
* 提案创建时把当时的段落版本/文本快照进 items；审批界面看到的永远是这份"提出时原文"。
* 审批时逐项做乐观版本检查：当前段落 version != base_version 即视为原稿已被改动，
  整单拒绝并列出冲突明细，调用 reconfirm 后才可重新落稿。
* 发布按 idempotency_key 去重；每次发布冻结当时的双语文本，旧版永远读冻结快照。
"""

from __future__ import annotations

import difflib
from datetime import datetime, timezone

from .errors import ServiceError
from .storage import Store

LANGS = ("zh", "en")


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def seg_key(lang: str, seg_id: str) -> str:
    return f"{lang}:{seg_id}"


def make_diff(old: str, new: str) -> list[str]:
    """按行生成 unified diff；单行文本也能看出增删。"""
    return list(
        difflib.unified_diff(
            old.splitlines(keepends=False) or [""],
            new.splitlines(keepends=False) or [""],
            fromfile="before",
            tofile="after",
            lineterm="",
        )
    )


class CoursewareService:
    def __init__(self, store: Store):
        self.store = store

    # ------------------------------------------------------------------
    # 工具
    # ------------------------------------------------------------------
    @staticmethod
    def _get_seg(db: dict, lang: str, seg_id: str) -> dict | None:
        return db["segments"].get(seg_key(lang, seg_id))

    def _require_seg(self, db: dict, lang: str, seg_id: str) -> dict:
        seg = self._get_seg(db, lang, seg_id)
        if seg is None:
            raise ServiceError(
                404, "segment_not_found", f"段落 {lang}:{seg_id} 不存在",
                {"lang": lang, "seg_id": seg_id},
            )
        return seg

    @staticmethod
    def _next_id(db: dict, kind: str, prefix: str) -> str:
        db["counters"][kind] += 1
        return f"{prefix}{db['counters'][kind]}"

    @staticmethod
    def _add_event(db: dict, etype: str, payload: dict) -> None:
        db["counters"]["event"] += 1
        db["audit"].append(
            {"seq": db["counters"]["event"], "at": now_iso(), "type": etype, **payload}
        )

    @staticmethod
    def _public_view(db: dict) -> dict:
        """当前公开版：取最近一次发布的冻结快照；从未发布则为空。"""
        if not db["releases"]:
            return {"released": False, "release_no": None, "segments": []}
        rel = db["releases"][-1]
        return {
            "released": True,
            "release_no": rel["release_no"],
            "at": rel["at"],
            "segments": sorted(
                rel["snapshot"].values(), key=lambda s: (s["seg_id"], s["lang"])
            ),
        }

    # ------------------------------------------------------------------
    # 课件初始化与查询
    # ------------------------------------------------------------------
    def seed(self, segments: list[dict]) -> dict:
        """灌入初始段落。seg_id 相同即视为同一段，两个语言分别录入。"""
        if not isinstance(segments, list) or not segments:
            raise ServiceError(400, "invalid_request", "segments 必须是非空列表")
        with self.store.txn() as db:
            for item in segments:
                lang = item.get("lang")
                seg_id = str(item.get("seg_id", ""))
                text = item.get("text")
                if lang not in LANGS or not seg_id or not isinstance(text, str):
                    raise ServiceError(
                        400, "invalid_segment",
                        "每个段落需要 lang(zh/en)、非空 seg_id、字符串 text",
                        {"item": item},
                    )
                key = seg_key(lang, seg_id)
                if key in db["segments"]:
                    raise ServiceError(
                        409, "segment_exists", f"段落 {key} 已存在，seed 不能覆盖",
                        {"seg_key": key},
                    )
                db["segments"][key] = {
                    "lang": lang,
                    "seg_id": seg_id,
                    "text": text,
                    "version": 1,
                    "updated_at": now_iso(),
                }
            self._add_event(db, "doc.seeded", {"count": len(segments)})
            return {"seeded": len(segments)}

    def get_working_doc(self) -> dict:
        with self.store.snapshot() as db:
            return {
                "segments": sorted(
                    db["segments"].values(), key=lambda s: (s["seg_id"], s["lang"])
                ),
                "latest_release": db["releases"][-1]["release_no"] if db["releases"] else None,
            }

    def get_public_doc(self) -> dict:
        with self.store.snapshot() as db:
            return self._public_view(db)

    # ------------------------------------------------------------------
    # 提案：single 只关联一种语言；bilingual 要求两语对应段同时变更
    # ------------------------------------------------------------------
    def create_proposal(self, body: dict) -> dict:
        mode = body.get("mode")
        lang = body.get("lang")
        items = body.get("items")
        title = body.get("title", "")
        author = body.get("author", "anonymous")
        if mode not in ("single", "bilingual"):
            raise ServiceError(400, "invalid_mode", "mode 只能是 single 或 bilingual")
        if mode == "single" and lang not in LANGS:
            raise ServiceError(400, "invalid_lang", "single 提案必须指定 lang=zh 或 en")
        if not isinstance(items, list) or not items:
            raise ServiceError(400, "invalid_items", "items 必须是非空列表")
        for it in items:
            if not isinstance(it, dict) or not str(it.get("seg_id", "")):
                raise ServiceError(400, "invalid_items", "每项需要非空 seg_id")
            if mode == "single" and not isinstance(it.get("new_text"), str):
                raise ServiceError(400, "invalid_items", "single 提案每项需要字符串 new_text")

        with self.store.txn() as db:
            normalized = []
            missing = []
            if mode == "single":
                for it in items:
                    seg_id = str(it["seg_id"])
                    seg = self._get_seg(db, lang, seg_id)
                    if seg is None:
                        # single 模式目标段不存在：请求指向了不存在的资源
                        raise ServiceError(
                            404, "segment_not_found",
                            f"目标段落 {lang}:{seg_id} 不存在，无法针对它提案",
                            {"lang": lang, "seg_id": seg_id},
                        )
                    normalized.append(
                        {
                            "lang": lang,
                            "seg_id": seg_id,
                            "new_text": it["new_text"],
                            "base_version": seg["version"],
                            "base_text": seg["text"],
                        }
                    )
            else:
                # 双语提案：每个 seg_id 两语都必须有对应段，否则整单按"缺项"拒绝
                for it in items:
                    seg_id = str(it["seg_id"])
                    changes = it.get("changes")
                    if not isinstance(changes, dict):
                        raise ServiceError(
                            400, "invalid_items",
                            "双语提案每项需要 changes 对象，内含 zh/en 两个新文本",
                            {"item": it},
                        )
                    pair = []
                    for l in LANGS:
                        seg = self._get_seg(db, l, seg_id)
                        if seg is None:
                            # 对应语言没有这个稳定编号的段 -> 缺项
                            missing.append({"lang": l, "seg_id": seg_id})
                            continue
                        new_text = changes.get(l)
                        if not isinstance(new_text, str):
                            raise ServiceError(
                                400, "invalid_items",
                                f"双语提案 {seg_id} 缺少 {l} 的新文本",
                                {"lang": l, "seg_id": seg_id},
                            )
                        pair.append(
                            {
                                "lang": l,
                                "seg_id": seg_id,
                                "new_text": new_text,
                                "base_version": seg["version"],
                                "base_text": seg["text"],
                            }
                        )
                    if len(pair) == 2:
                        normalized.extend(pair)
            if missing:
                # 缺项直接拒绝，不落任何半套内容
                self._add_event(
                    db, "proposal.rejected_missing",
                    {"mode": mode, "missing": missing},
                )
                raise ServiceError(
                    400, "missing_counterpart",
                    "双语提案存在缺项（或目标段不存在），不能放半套",
                    {"missing": missing},
                )

            pid = self._next_id(db, "proposal", "p")
            proposal = {
                "id": pid,
                "title": title,
                "author": author,
                "mode": mode,
                "lang": lang if mode == "single" else None,
                "status": "pending",
                "created_at": now_iso(),
                "confirmed_at": None,
                "approved_at": None,
                "approved_by": None,
                "release_no": None,
                # 审批界面就展示 items 里的 base_text/base_version——提出时对应的段落版本
                "items": normalized,
            }
            db["proposals"][pid] = proposal
            self._add_event(db, "proposal.created", {"proposal_id": pid, "mode": mode})
            return self._proposal_view(db, pid)

    def list_proposals(self, status: str | None = None) -> dict:
        with self.store.snapshot() as db:
            out = [self._proposal_view(db, pid) for pid in sorted(db["proposals"])]
            if status:
                out = [p for p in out if p["status"] == status]
            return {"proposals": out}

    def get_proposal(self, pid: str) -> dict:
        with self.store.snapshot() as db:
            if pid not in db["proposals"]:
                raise ServiceError(404, "proposal_not_found", f"提案 {pid} 不存在")
            return self._proposal_view(db, pid)

    @staticmethod
    def _proposal_view(db: dict, pid: str) -> dict:
        p = db["proposals"][pid]
        view = {k: v for k, v in p.items()}
        # 实时计算哪些条目已被别的提案改动，审批列表无需重新拉文档即可发现
        conflicts = []
        for it in p["items"]:
            seg = db["segments"].get(seg_key(it["lang"], it["seg_id"]))
            if seg is None:
                conflicts.append({**_item_ref(it), "reason": "segment_gone"})
            elif seg["version"] != it["base_version"]:
                conflicts.append(
                    {
                        **_item_ref(it),
                        "base_version": it["base_version"],
                        "current_version": seg["version"],
                        "reason": "original_changed",
                    }
                )
        view["stale_items"] = conflicts
        view["is_stale"] = bool(conflicts) and p["status"] == "pending"
        return view

    # ------------------------------------------------------------------
    # 审批：版本冲突 -> 409；reconfirm 把快照基线重新对齐到现稿
    # ------------------------------------------------------------------
    def _find_conflicts(self, db: dict, proposal: dict) -> list[dict]:
        conflicts = []
        for it in proposal["items"]:
            seg = self._get_seg(db, it["lang"], it["seg_id"])
            if seg is None:
                conflicts.append({**_item_ref(it), "reason": "segment_gone"})
            elif seg["version"] != it["base_version"]:
                changed_by = self._last_changer(db, it["lang"], it["seg_id"])
                conflicts.append(
                    {
                        **_item_ref(it),
                        "base_version": it["base_version"],
                        "current_version": seg["version"],
                        "current_text": seg["text"],
                        "changed_by_proposal": changed_by,
                        "reason": "original_changed",
                    }
                )
        return conflicts

    @staticmethod
    def _last_changer(db: dict, lang: str, seg_id: str) -> str | None:
        """从审计流水倒查最后一次改动该段的提案。"""
        for ev in reversed(db["audit"]):
            if ev.get("type") == "proposal.applied":
                for c in ev.get("changes", []):
                    if c["lang"] == lang and c["seg_id"] == seg_id:
                        return ev.get("proposal_id")
        return None

    def approve_proposal(self, pid: str, approver: str) -> dict:
        with self.store.txn() as db:
            proposal = db["proposals"].get(pid)
            if proposal is None:
                raise ServiceError(404, "proposal_not_found", f"提案 {pid} 不存在")
            if proposal["status"] != "pending":
                raise ServiceError(
                    409, "proposal_not_pending",
                    f"提案 {pid} 当前状态为 {proposal['status']}，不能审批",
                    {"status": proposal["status"]},
                )

            conflicts = self._find_conflicts(db, proposal)
            if conflicts:
                self._add_event(
                    db, "proposal.conflict",
                    {"proposal_id": pid, "conflicts": conflicts},
                )
                raise ServiceError(
                    409, "original_changed",
                    "原稿已被其他提案改动，请先查看冲突并重新确认（reconfirm）",
                    {"proposal_id": pid, "conflicts": conflicts},
                )

            changes = []
            noop = []
            for it in proposal["items"]:
                seg = self._require_seg(db, it["lang"], it["seg_id"])
                if seg["text"] == it["new_text"]:
                    noop.append(_item_ref(it))
                    continue
                old_text, old_version = seg["text"], seg["version"]
                seg["text"] = it["new_text"]
                seg["version"] = old_version + 1
                seg["updated_at"] = now_iso()
                changes.append(
                    {
                        "lang": it["lang"],
                        "seg_id": it["seg_id"],
                        "from_version": old_version,
                        "to_version": old_version + 1,
                        "diff": make_diff(old_text, it["new_text"]),
                    }
                )

            proposal["status"] = "approved"
            proposal["approved_at"] = now_iso()
            proposal["approved_by"] = approver
            self._add_event(
                db,
                "proposal.applied",
                {
                    "proposal_id": pid,
                    "approver": approver,
                    "changes": changes,
                    "noops": noop,
                },
            )
            return self._proposal_view(db, pid)

    def reconfirm_proposal(self, pid: str, body: dict) -> dict:
        """提案与现稿冲突后，审批人据此把基线重新对齐；可同时修订 new_text。"""
        overrides = {}
        for it in body.get("items", []) or []:
            overrides[(it.get("lang"), str(it.get("seg_id", "")))] = it.get("new_text")
        with self.store.txn() as db:
            proposal = db["proposals"].get(pid)
            if proposal is None:
                raise ServiceError(404, "proposal_not_found", f"提案 {pid} 不存在")
            if proposal["status"] != "pending":
                raise ServiceError(
                    409, "proposal_not_pending",
                    f"提案 {pid} 当前状态为 {proposal['status']}，不能重新确认",
                    {"status": proposal["status"]},
                )

            rebased, still_missing = [], []
            for it in proposal["items"]:
                seg = self._get_seg(db, it["lang"], it["seg_id"])
                if seg is None:
                    still_missing.append(_item_ref(it))
                    continue
                new_text = overrides.get((it["lang"], it["seg_id"]), it["new_text"])
                if not isinstance(new_text, str):
                    raise ServiceError(400, "invalid_items", "覆盖文本必须是字符串")
                rebased.append(
                    {
                        "lang": it["lang"],
                        "seg_id": it["seg_id"],
                        "new_text": new_text,
                        "base_version": seg["version"],
                        "base_text": seg["text"],
                    }
                )
            if still_missing:
                raise ServiceError(
                    409, "segment_gone",
                    "对应段落已不存在，无法重新确认",
                    {"missing": still_missing},
                )

            proposal["items"] = rebased
            proposal["confirmed_at"] = now_iso()
            self._add_event(
                db, "proposal.reconfirmed",
                {"proposal_id": pid, "items": [_item_ref(i) for i in rebased]},
            )
            return self._proposal_view(db, pid)

    # ------------------------------------------------------------------
    # 发布：幂等键去重 + 冻结双语快照，旧稿永远读发布时的固定版本
    # ------------------------------------------------------------------
    def release(self, body: dict) -> dict:
        idem = body.get("idempotency_key")
        note = body.get("note", "")
        if not idem or not isinstance(idem, str):
            raise ServiceError(400, "invalid_request", "发布必须带字符串 idempotency_key")

        with self.store.txn() as db:
            if idem in db["idempotency"]:
                # 同一个发布请求重发：返回原发布，不另起一版
                existing_no = db["idempotency"][idem]
                self._add_event(
                    db, "release.dedup",
                    {"idempotency_key": idem, "release_no": existing_no},
                )
                return {"deduped": True, "release": self._release_view(db, existing_no)}

            approved = [
                p for p in db["proposals"].values() if p["status"] == "approved"
            ]
            snapshot = {
                key: {
                    "lang": seg["lang"],
                    "seg_id": seg["seg_id"],
                    "text": seg["text"],
                    "version": seg["version"],
                }
                for key, seg in db["segments"].items()
            }
            rel_no = self._next_id(db, "release", "r")
            record = {
                "release_no": rel_no,
                "at": now_iso(),
                "note": note,
                "idempotency_key": idem,
                "snapshot": snapshot,
                "included_proposals": sorted(p["id"] for p in approved),
            }
            db["releases"].append(record)
            db["idempotency"][idem] = rel_no
            for p in approved:
                p["status"] = "released"
                p["release_no"] = rel_no
            self._add_event(
                db,
                "release.created",
                {
                    "release_no": rel_no,
                    "idempotency_key": idem,
                    "included_proposals": record["included_proposals"],
                },
            )
            return {"deduped": False, "release": record}

    def list_releases(self) -> dict:
        with self.store.snapshot() as db:
            return {"releases": [self._release_view(db, r["release_no"]) for r in db["releases"]]}

    def get_release(self, rel_no: str) -> dict:
        with self.store.snapshot() as db:
            if not any(r["release_no"] == rel_no for r in db["releases"]):
                raise ServiceError(404, "release_not_found", f"发布版 {rel_no} 不存在")
            return self._release_view(db, rel_no)

    @staticmethod
    def _release_view(db: dict, rel_no: str) -> dict:
        record = next(r for r in db["releases"] if r["release_no"] == rel_no)
        return {
            "release_no": record["release_no"],
            "at": record["at"],
            "note": record["note"],
            "idempotency_key": record["idempotency_key"],
            "included_proposals": record["included_proposals"],
            "segments": sorted(
                record["snapshot"].values(), key=lambda s: (s["seg_id"], s["lang"])
            ),
        }

    # ------------------------------------------------------------------
    # 追溯：指定一句为何在当前公开版仍是旧样子
    # ------------------------------------------------------------------
    def explain(self, lang: str, seg_id: str) -> dict:
        if lang not in LANGS:
            raise ServiceError(400, "invalid_lang", "lang 只能是 zh 或 en")
        with self.store.snapshot() as db:
            seg = self._get_seg(db, lang, seg_id)
            if seg is None:
                raise ServiceError(
                    404, "segment_not_found", f"段落 {lang}:{seg_id} 不存在",
                    {"lang": lang, "seg_id": seg_id},
                )
            public = self._public_view(db)
            pub_seg = next(
                (s for s in public["segments"]
                 if s["lang"] == lang and s["seg_id"] == seg_id),
                None,
            )

            touching = []
            for pid in sorted(db["proposals"]):
                p = db["proposals"][pid]
                for it in p["items"]:
                    if it["lang"] == lang and it["seg_id"] == seg_id:
                        touching.append(
                            {
                                "proposal_id": pid,
                                "status": p["status"],
                                "base_version": it["base_version"],
                                "new_text": it["new_text"],
                                "approved_at": p["approved_at"],
                                "release_no": p["release_no"],
                            }
                        )

            history = []
            for ev in db["audit"]:
                for c in ev.get("changes", []):
                    if c["lang"] == lang and c["seg_id"] == seg_id:
                        history.append(
                            {
                                "seq": ev["seq"],
                                "at": ev["at"],
                                "proposal_id": ev.get("proposal_id"),
                                "from_version": c["from_version"],
                                "to_version": c["to_version"],
                                "diff": c["diff"],
                            }
                        )

            reasons = []
            if not public["released"]:
                reasons.append("课件从未发布，公开版为空，任何已通过的提案都还没对外")
            elif pub_seg is None:
                reasons.append("当前公开版发布时该段尚不存在，旧稿按发布时冻结的内容读取")
            elif pub_seg["version"] == seg["version"]:
                reasons.append("工作稿与当前公开版一致：没有已落稿但未发布的改动")
            else:
                reasons.append(
                    f"该段工作稿已到 v{seg['version']}，但当前公开版 {public['release_no']} "
                    f"冻结的是 v{pub_seg['version']}；改动已落稿，需要一次新发布才会公开"
                )
            pending = [t["proposal_id"] for t in touching if t["status"] == "pending"]
            if pending:
                reasons.append(f"仍有待审批提案 {pending}，其改动尚未落稿，公开版自然不会变化")

            return {
                "lang": lang,
                "seg_id": seg_id,
                "working": {"text": seg["text"], "version": seg["version"]},
                "public": pub_seg,
                "public_release": public["release_no"],
                "reasons": reasons,
                "touching_proposals": touching,
                "change_history": history,
            }

    def get_audit(self) -> dict:
        with self.store.snapshot() as db:
            return {"events": db["audit"]}


def _item_ref(it: dict) -> dict:
    return {"lang": it["lang"], "seg_id": it["seg_id"]}
