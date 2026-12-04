"""高层 Python 接口：CLI、HTTP 服务、校验脚本与测试都调用这里。

典型流程：

.. code-block:: python

    store = Store("data/sample.db")
    seed_canonical("data/sample.db", force=True)   # 或用 cli seed-sample
    api.distribute(store, "art-autumn")            # 比对两份已交回审校 → 冲突片段
    api.claim(store, frag_id, "arbiter-chen")      # 领取
    api.submit_decision(store, fragment_id=fid, actor="arbiter-chen",
                        submission_id="dec-001", choice="b", rationale="...")
    plan = api.build_plan(store, "art-autumn")     # 对齐最新版本，分出可应用/单列
    result = api.apply_plan(store, "art-autumn")    # 生成合并新版本
"""

from __future__ import annotations

import hashlib
import os
from collections import defaultdict
from typing import Any

from . import domain
from .storage import Store, new_id, now_iso

# 简单演示身份：不接外部登录，请求里带 actor / X-Demo-User 即可
DEMO_IDENTITIES: dict[str, str] = {
    "reviewer-a": "审校甲·林岚",
    "reviewer-b": "审校乙·周舟",
    "arbiter-chen": "第三审校·陈主编",
    "demo-user": "本机演示用户",
}

VALID_CHOICES = {"a", "b", "custom", "drop"}


def default_db_path() -> str:
    return os.environ.get("JOURNAL_REVIEW_DB", os.path.join("data", "journal_review.db"))


def actor_display(actor: str | None) -> str:
    if not actor:
        return "未知身份"
    return DEMO_IDENTITIES.get(actor, actor)


# ---------------------------------------------------------------------------
# 版本选择与分发
# ---------------------------------------------------------------------------

def pick_source_version(store: Store, article_id: str) -> dict[str, Any]:
    """选择“两份审校共同面对的同一版”：已交回审校记录最多的版本，并列取最早。"""
    versions = store.list_versions(article_id)
    if not versions:
        raise KeyError(f"文章不存在或没有版本: {article_id}")
    scored = [
        (store.submitted_review_count(v["version_id"]), v["seq"], v)
        for v in versions
    ]
    scored.sort(key=lambda t: (-t[0], t[1]))
    return scored[0][2]


def distribute(store: Store, article_id: str) -> dict[str, Any]:
    """比对同一版的两份已交回审校，按段落标识归组并落库冲突片段。幂等。"""
    article = store.get_article(article_id)
    if article is None:
        raise KeyError(f"文章不存在: {article_id}")
    source = pick_source_version(store, article_id)
    vid = source["version_id"]

    annotations = store.comparison_annotations(vid)
    paragraphs = store.get_paragraphs(vid)
    text_by_pid = {p["pid"]: p["text"] for p in paragraphs}

    clusters = domain.detect_clusters(annotations, text_by_pid)
    fragments: list[dict[str, Any]] = []
    for cl in clusters:
        ids = [m["annotation_id"] for m in cl["members"]]
        digest = hashlib.sha1(",".join(ids).encode("utf-8")).hexdigest()[:8]
        fragment_id = f"frag-{source['seq']}-{cl['pid']}-{digest}"
        frag, _created = store.upsert_fragment(
            fragment_id=fragment_id,
            version_id=vid,
            pid=cl["pid"],
            cluster_key=cl["cluster_key"],
            reason_code=cl["reason_code"],
            reason=cl["reason"],
            annotation_ids=ids,
        )
        fragments.append(frag)

    return {
        "article_id": article_id,
        "title": article["title"],
        "source_version": source,
        "annotation_count": len(annotations),
        "fragment_count": len(fragments),
        "fragments": fragments,
    }


# ---------------------------------------------------------------------------
# 领取与裁决
# ---------------------------------------------------------------------------

def claim(store: Store, fragment_id: str, actor: str) -> dict[str, Any]:
    if store.get_fragment(fragment_id) is None:
        raise KeyError(f"片段不存在: {fragment_id}")
    return store.claim_fragment(fragment_id, actor)


def _resolve_choice_annotation(fragment: dict[str, Any], choice: str) -> str:
    reviewers = sorted({m["reviewer"] for m in fragment.get("annotations", [])})
    if choice == "a":
        target = reviewers[0] if reviewers else None
    elif choice == "b":
        target = reviewers[1] if len(reviewers) > 1 else (reviewers[0] if reviewers else None)
    else:
        raise ValueError(f"choice 必须是 a/b/custom/drop，收到 {choice!r}")
    if target is None:
        raise ValueError("片段中没有可对应的审校意见")
    candidates = [m for m in fragment["annotations"] if m["reviewer"] == target]
    mutating = [m for m in candidates if m["kind"] in domain.MUTATING_KINDS]
    picked = (mutating or candidates)[0]
    return picked["annotation_id"]


def submit_decision(
    store: Store, *, fragment_id: str, actor: str, submission_id: str,
    choice: str | None = None, select_annotation_id: str | None = None,
    custom_text: str | None = None, rationale: str | None = None,
) -> dict[str, Any]:
    """提交第三次裁决。

    - ``choice='a'/'b'``：采纳两份意见中排序后的甲/乙方；
    - ``choice='custom'`` + ``custom_text``：裁决人给出新文案；
    - ``choice='drop'``：两方意见都不采纳，正文不改；
    - 也可用 ``select_annotation_id`` 直接指定采纳某条原始意见。
    ``submission_id`` 是提交编号，重复提交返回原结果。
    """
    if not submission_id:
        raise ValueError("必须提供提交编号 submission_id（防重复）")
    fragment = store.get_fragment(fragment_id)
    if fragment is None:
        raise KeyError(f"片段不存在: {fragment_id}")

    payload: dict[str, Any] = {}
    selected_id = select_annotation_id

    if select_annotation_id:
        member_ids = {m["annotation_id"] for m in fragment.get("annotations", [])}
        if select_annotation_id not in member_ids:
            raise ValueError(
                f"指定意见 {select_annotation_id} 不属于片段 {fragment_id}"
            )
        if choice is None:
            chosen = next(m for m in fragment["annotations"]
                          if m["annotation_id"] == select_annotation_id)
            choice = "a" if chosen["reviewer"] == "reviewer-a" else (
                "b" if chosen["reviewer"] == "reviewer-b" else "custom"
            )
    elif choice is None:
        raise ValueError("必须提供 choice（a/b/custom/drop）或 select_annotation_id")

    if choice not in VALID_CHOICES:
        raise ValueError(f"choice 必须是 {sorted(VALID_CHOICES)}，收到 {choice!r}")

    if choice in ("a", "b") and not selected_id:
        selected_id = _resolve_choice_annotation(fragment, choice)
    if choice == "custom":
        if not custom_text or not custom_text.strip():
            raise ValueError("custom 裁决必须提供 --custom-text")
        payload["custom_text"] = custom_text.strip()
        selected_id = None
    if choice == "drop":
        selected_id = None

    return store.submit_decision(
        fragment_id=fragment_id,
        actor=actor,
        submission_id=submission_id,
        choice=choice,
        selected_annotation_id=selected_id,
        payload=payload,
        rationale=rationale,
    )


# ---------------------------------------------------------------------------
# 描述与计划
# ---------------------------------------------------------------------------

def describe_annotation(ann: dict[str, Any]) -> str:
    kind = ann.get("kind")
    if kind == "delete_paragraph":
        return "删除整个段落"
    if kind == "replace_text":
        return f"把“{ann.get('anchor', '')}”改为“{ann.get('proposed', '')}”"
    if kind == "delete_text":
        return f"删除文字“{ann.get('anchor', '')}”"
    if kind == "insert_text":
        return f"在“{ann.get('anchor', '')}”之后插入“{ann.get('proposed', '')}”"
    if kind == "comment":
        return f"批注：{ann.get('note', '')}"
    if kind == "keep":
        return "主张保留原文"
    return kind or "未知操作"


def describe_edit(edit: dict[str, Any]) -> str:
    op = edit.get("op")
    if op == "delete_paragraph":
        return "删除整个段落"
    if op == "replace_text":
        tag = "（裁决自定义文案）" if edit.get("custom") else ""
        return f"把“{edit.get('find', '')}”改为“{edit.get('replacement', '')}”{tag}"
    if op == "delete_text":
        return f"删除文字“{edit.get('find', '')}”"
    if op == "insert_text":
        return f"在位置 {edit.get('start')} 插入“{edit.get('replacement', '')}”"
    return str(op)


def _direct_item(group: list[dict[str, Any]], source_paras, target_paras) -> dict[str, Any]:
    first = group[0]
    pid = first["pid"]
    kind = first["kind"]
    reviewers = sorted({a["reviewer"] for a in group})
    names = sorted({a.get("reviewer_name") or a["reviewer"] for a in group})

    if kind == "comment":
        return {
            "key": f"note-{first['annotation_id']}",
            "item_type": "note",
            "decision_origin": None,
            "pid": pid,
            "provenance": first["reviewer"],
            "provenance_text": f"来自 {first.get('reviewer_name')} 的批注",
            "review_sources": reviewers,
            "annotation_ids": [a["annotation_id"] for a in group],
            "fragment_id": None,
            "decision": None,
            "arbiter": None,
            "choice": None,
            "edit": None,
            "change_desc": first.get("note") or describe_annotation(first),
            "note": first.get("note"),
            "placement": domain.classify_placement(None, pid, source_paras, target_paras),
            "applicable": False,
        }

    if kind == "keep":
        edit = domain.edit_from_annotation(first)
        placement = domain.classify_placement(edit, pid, source_paras, target_paras)
        return {
            "key": f"keep-{first['annotation_id']}",
            "item_type": "keep",
            "decision_origin": "reviews",
            "pid": pid,
            "provenance": "both" if len(reviewers) > 1 else first["reviewer"],
            "provenance_text": "两份意见都主张保留" if len(reviewers) > 1
            else f"来自 {first.get('reviewer_name')} 的保留意见",
            "review_sources": reviewers,
            "annotation_ids": [a["annotation_id"] for a in group],
            "fragment_id": None,
            "decision": None,
            "arbiter": None,
            "choice": None,
            "edit": edit,
            "change_desc": describe_annotation(first),
            "placement": placement,
            "applicable": False,
        }

    identical_across_reviewers = len(reviewers) > 1
    edit = domain.edit_from_annotation(first)
    placement = domain.classify_placement(edit, pid, source_paras, target_paras)
    if identical_across_reviewers:
        key = f"direct-both-{pid}-{hashlib.sha1(','.join(a['annotation_id'] for a in group).encode()).hexdigest()[:8]}"
        provenance = "both"
        provenance_text = "两份审校独立给出相同意见（" + "、".join(names) + "）"
    else:
        key = f"direct-{first['annotation_id']}"
        provenance = first["reviewer"]
        provenance_text = f"仅来自 {first.get('reviewer_name')} 的单份审校意见"

    return {
        "key": key,
        "item_type": "text_change",
        "decision_origin": "reviews",
        "pid": pid,
        "provenance": provenance,
        "provenance_text": provenance_text,
        "review_sources": reviewers,
        "annotation_ids": [a["annotation_id"] for a in group],
        "fragment_id": None,
        "decision": None,
        "arbiter": None,
        "choice": None,
        "edit": edit,
        "change_desc": describe_annotation(first),
        "placement": placement,
        "applicable": bool(placement["applicable"]),
    }


def _adjudicated_item(fragment: dict[str, Any], source_paras, target_paras) -> dict[str, Any]:
    decision = fragment.get("decision")
    base = {
        "key": f"arb-{fragment['fragment_id']}",
        "item_type": "text_change",
        "pid": fragment["pid"],
        "annotation_ids": list(fragment["annotation_ids"]),
        "fragment_id": fragment["fragment_id"],
        "reason_code": fragment["reason_code"],
        "reason": fragment["reason"],
        "raw_opinions": [
            {
                "annotation_id": m["annotation_id"],
                "reviewer": m["reviewer"],
                "reviewer_name": m.get("reviewer_name"),
                "kind": m["kind"],
                "description": describe_annotation(m),
                "note": m.get("note"),
            }
            for m in fragment.get("annotations", [])
        ],
    }

    if decision is None:
        raw_summary = " ｜ ".join(
            f"{m.get('reviewer_name')}：{describe_annotation(m)}"
            for m in fragment.get("annotations", [])
        )
        return {
            **base,
            "item_type": "pending",
            "decision_origin": None,
            "provenance": "pending",
            "provenance_text": "尚无第三次裁决",
            "review_sources": sorted({m["reviewer"] for m in fragment.get("annotations", [])}),
            "decision": None,
            "arbiter": None,
            "choice": None,
            "edit": None,
            "change_desc": fragment["reason"],
            "raw_summary": raw_summary,
            "placement": domain.classify_placement(
                None, fragment["pid"], source_paras, target_paras
            ),
            "applicable": False,
        }

    actor = decision["actor"]
    choice = decision["choice"]
    selected = None
    if decision.get("selected_annotation_id"):
        selected = next(
            (m for m in fragment.get("annotations", [])
             if m["annotation_id"] == decision["selected_annotation_id"]),
            None,
        )

    if choice == "drop":
        return {
            **base,
            "item_type": "resolved_drop",
            "decision_origin": "arbiter",
            "provenance": f"arbiter:{actor}",
            "provenance_text": f"第三次裁决（{actor_display(actor)}）：两方意见均不采纳，正文不改",
            "review_sources": sorted({m["reviewer"] for m in fragment.get("annotations", [])}),
            "decision": decision,
            "arbiter": actor,
            "choice": choice,
            "edit": None,
            "change_desc": "裁决放弃全部修改",
            "placement": {"code": "decided_drop",
                         "label": "已裁决不修改，无需落位", "applicable": False},
            "applicable": False,
        }

    if choice == "custom":
        custom_text = (decision.get("payload") or {}).get("custom_text", "")
        edit = domain.custom_edit_for_fragment(fragment, custom_text)
        adopted_text = f"裁决人自定义文案“{custom_text}”"
    else:
        if selected is None:  # 兜底：按 choice 解析
            sid = _resolve_choice_annotation(fragment, choice)
            selected = next(m for m in fragment["annotations"] if m["annotation_id"] == sid)
        edit = domain.edit_from_annotation(selected)
        adopted_text = f"采纳 {selected.get('reviewer_name')} 的意见：{describe_annotation(selected)}"

    placement = domain.classify_placement(edit, fragment["pid"], source_paras, target_paras)
    return {
        **base,
        "item_type": "text_change",
        "decision_origin": "arbiter",
        "provenance": f"arbiter:{actor}",
        "provenance_text": f"第三次裁决（{actor_display(actor)}）：{adopted_text}",
        "review_sources": sorted({m["reviewer"] for m in fragment.get("annotations", [])}),
        "decision": decision,
        "arbiter": actor,
        "choice": choice,
        "selected_annotation_id": decision.get("selected_annotation_id"),
        "rationale": decision.get("rationale"),
        "edit": edit,
        "change_desc": describe_edit(edit) if edit else adopted_text,
        "placement": placement,
        "applicable": bool(placement["applicable"]),
    }


def build_plan(store: Store, article_id: str,
               target_version_id: str | None = None) -> dict[str, Any]:
    """构建合并计划：所有决定对齐到目标版本，分桶并标注来源。"""
    distribution = distribute(store, article_id)
    article = store.get_article(article_id)
    source = distribution["source_version"]
    source_paras = {p["pid"]: p for p in store.get_paragraphs(source["version_id"])}

    if target_version_id:
        target = store.get_version(target_version_id)
        if target is None or target["article_id"] != article_id:
            raise KeyError(f"目标版本不存在或不属于该文章: {target_version_id}")
    else:
        target = store.latest_version(article_id) or source
    target_paras = {p["pid"]: p for p in store.get_paragraphs(target["version_id"])}

    fragments = store.list_fragments(version_id=source["version_id"])
    clustered_ids: set[str] = set()
    for f in fragments:
        clustered_ids.update(f["annotation_ids"])

    unclustered = [
        a for a in store.comparison_annotations(source["version_id"])
        if a["annotation_id"] not in clustered_ids
    ]

    # 未进入冲突簇的意见：按“完全相同的修改签名”合并两人一致建议
    groups: dict[tuple, list[dict[str, Any]]] = defaultdict(list)
    for ann in unclustered:
        sig = (ann["pid"], ann["kind"], ann.get("start"), ann.get("end"),
               ann.get("anchor"), ann.get("proposed"))
        groups[sig].append(ann)

    items: list[dict[str, Any]] = []
    for group in groups.values():
        items.append(_direct_item(group, source_paras, target_paras))
    for frag in fragments:
        items.append(_adjudicated_item(frag, source_paras, target_paras))

    # 已经在某次 apply-plan 中落库的条目：重启后再看计划时单独归为
    # “已应用”，不参与本次可应用/冲突分桶，避免把合并稿里的新文本误判成锚点冲突。
    applied_by_key: dict[str, dict[str, Any]] = {}
    for audit in store.list_applied_items(article_id):
        if audit["status"] == "applied":
            applied_by_key[audit["item_key"]] = audit
    for item in items:
        audit = applied_by_key.get(item["key"])
        item["already_applied"] = audit is not None
        item["applied_in_version"] = audit["target_version_id"] if audit else None

    applied_keys = set(applied_by_key)
    already_applied = [i for i in items if i["key"] in applied_keys]
    applicable = [
        i for i in items
        if i["applicable"] and i["item_type"] == "text_change"
        and i["key"] not in applied_keys
    ]
    # 已形成正文改动项、但因新版本对齐问题不能自动应用的：移位/文本冲突/缺失。
    # 包含“已有第三次裁决但落不了位”的片段项，以及未进冲突簇的单份修改项。
    manual = [
        i for i in items
        if i["item_type"] == "text_change" and not i["applicable"]
        and i["key"] not in applied_keys
    ]
    pending = [i for i in items if i["item_type"] == "pending"]
    notes = [i for i in items if i["item_type"] in ("note", "keep")]
    resolved_drop = [i for i in items if i["item_type"] == "resolved_drop"]

    # 去重保险（同一 item 不应同时进两桶）
    def _dedup(seq):
        seen, out = set(), []
        for i in seq:
            if i["key"] not in seen:
                seen.add(i["key"])
                out.append(i)
        return out

    already_applied, applicable, manual, pending, notes, resolved_drop = (
        _dedup(already_applied), _dedup(applicable), _dedup(manual),
        _dedup(pending), _dedup(notes), _dedup(resolved_drop),
    )

    direct_count = sum(1 for i in applicable if i["decision_origin"] == "reviews")
    both_count = sum(1 for i in applicable if i["provenance"] == "both")
    solo_count = direct_count - both_count
    arbiter_count = sum(1 for i in applicable if i["decision_origin"] == "arbiter")
    manual_moved = sum(1 for i in manual if i["placement"]["code"] == "moved")
    manual_conflict = sum(1 for i in manual if i["placement"]["code"] == "text_conflict")
    manual_missing = sum(1 for i in manual if i["placement"]["code"] == "missing")

    conclusion = (
        f"当前目标版本 {target['version_id']} 下，共 {len(applicable)} 处可以一起应用："
        f"{both_count} 处来自两份审校的一致意见、{solo_count} 处来自单份审校意见、"
        f"{arbiter_count} 处来自第三次裁决；"
        f"另有 {len(manual)} 处因新版本"
        f"{'位置变化 ' + str(manual_moved) + ' 处、' if manual_moved else ''}"
        f"{'文本冲突 ' + str(manual_conflict) + ' 处、' if manual_conflict else ''}"
        f"{'段落缺失 ' + str(manual_missing) + ' 处' if manual_missing else ''}"
        f"{'（无）' if not (manual_moved or manual_conflict or manual_missing) else ''}"
        f"而单列待编辑处理；{len(pending)} 处尚待裁决；{len(notes)} 条批注不改正文；"
        f"{len(already_applied)} 处已在此前合并中应用（见 applied 留痕）。"
    )

    return {
        "article_id": article_id,
        "title": article["title"],
        "generated_at": now_iso(),
        "source_version": {k: source[k] for k in ("version_id", "seq", "label")},
        "target_version": {k: target[k] for k in ("version_id", "seq", "label")},
        "applicable": applicable,
        "manual": manual,
        "pending": pending,
        "notes": notes,
        "resolved_no_change": resolved_drop,
        "already_applied": already_applied,
        "counts": {
            "applicable": len(applicable),
            "applicable_from_both_reviews": both_count,
            "applicable_from_single_review": solo_count,
            "applicable_from_arbiter": arbiter_count,
            "manual_moved": manual_moved,
            "manual_text_conflict": manual_conflict,
            "manual_missing": manual_missing,
            "pending": len(pending),
            "notes": len(notes),
            "resolved_drop": len(resolved_drop),
            "already_applied": len(already_applied),
        },
        "conclusion": conclusion,
    }


# ---------------------------------------------------------------------------
# 应用计划 → 生成新版本
# ---------------------------------------------------------------------------

def apply_plan(store: Store, article_id: str, actor: str = "editor-demo",
               label: str | None = None) -> dict[str, Any]:
    """把 ``plan['applicable']`` 的决定应用到目标版本，生成一个新版本。

    位置变化/文本冲突/未裁决的项一律不应用，只在 ``applied_items`` 留痕。
    """
    plan = build_plan(store, article_id)
    target_vid = plan["target_version"]["version_id"]
    target_paragraphs = store.get_paragraphs(target_vid)

    edits_by_pid: dict[str, list[dict[str, Any]]] = defaultdict(list)
    delete_pids: set[str] = set()
    for item in plan["applicable"]:
        edit = item.get("edit")
        if not edit:
            continue
        if edit["op"] == "delete_paragraph":
            delete_pids.add(item["pid"])
        else:
            edits_by_pid[item["pid"]].append(edit)

    new_paragraphs: list[dict[str, Any]] = []
    patched_texts: dict[str, str] = {}
    for p in target_paragraphs:
        pid = p["pid"]
        if pid in delete_pids:
            continue
        text = p["text"]
        if pid in edits_by_pid:
            text = domain.apply_edits_to_text(text, edits_by_pid[pid])
            patched_texts[pid] = text
        new_paragraphs.append({"pid": pid, "ord": len(new_paragraphs), "text": text})

    versions = store.list_versions(article_id)
    new_seq = max(v["seq"] for v in versions) + 1
    new_version_id = f"{article_id}-v{new_seq}"
    new_label = label or f"合并稿 v{new_seq}：仅应用可复用决定（{len(plan['applicable'])} 处）"

    run_id = new_id("run")
    audits: list[dict[str, Any]] = []

    def _audit(item: dict[str, Any], status: str, detail: str | None = None) -> None:
        audits.append({
            "item_key": item["key"],
            "pid": item["pid"],
            "provenance": item.get("provenance", ""),
            "annotation_ids": item.get("annotation_ids", []),
            "fragment_id": item.get("fragment_id"),
            "decision_id": (item.get("decision") or {}).get("decision_id"),
            "status": status,
            "detail": detail or item.get("change_desc", ""),
        })

    for item in plan["applicable"]:
        _audit(item, "applied",
               f"已应用到 {new_version_id} 段落 {item['pid']}：{item['change_desc']}")
    for item in plan["manual"]:
        _audit(item, f"skipped_{item['placement']['code']}",
               f"未自动应用：{item['placement']['label']}")
    for item in plan["pending"]:
        _audit(item, "skipped_pending", "片段尚未裁决")
    for item in plan["notes"]:
        _audit(item, "note_only", "批注类意见，不产生正文改动")
    for item in plan.get("resolved_no_change", []):
        _audit(item, "resolved_no_change", item["change_desc"])

    store.record_plan_run(
        run_id, article_id, plan["source_version"]["version_id"], target_vid,
        plan["counts"],
    )
    store.commit_merged_version(
        article_id=article_id,
        run_id=run_id,
        source_version_id=plan["source_version"]["version_id"],
        target_version_id=target_vid,
        new_version_id=new_version_id,
        seq=new_seq,
        label=new_label,
        note=f"由演示身份 {actor} 执行 apply-plan 生成；冲突/移位项未硬合。",
        paragraphs=new_paragraphs,
        audits=audits,
    )

    return {
        "run_id": run_id,
        "article_id": article_id,
        "target_version_id": target_vid,
        "new_version_id": new_version_id,
        "new_label": new_label,
        "applied": [
            {"key": i["key"], "pid": i["pid"],
             "provenance_text": i["provenance_text"],
             "change_desc": i["change_desc"]}
            for i in plan["applicable"]
        ],
        "skipped": [
            {"key": i["key"], "pid": i["pid"],
             "status": f"skipped_{i['placement']['code']}",
             "reason": i["placement"]["label"]}
            for i in plan["manual"]
        ] + [
            {"key": i["key"], "pid": i["pid"], "status": "skipped_pending",
             "reason": "尚未裁决"} for i in plan["pending"]
        ],
        "patched_paragraphs": patched_texts,
        "plan_counts": plan["counts"],
    }
