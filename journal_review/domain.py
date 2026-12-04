"""纯领域逻辑：审校意见归组、冲突检测、跨版本位置对齐、补丁应用与报告渲染。

所有函数都不碰数据库，方便单元测试与并发脚本直接核对。
"""

from __future__ import annotations

import json
from collections import defaultdict
from typing import Any, Iterable

# ---------------------------------------------------------------------------
# 常量与中文文案
# ---------------------------------------------------------------------------

MUTATING_KINDS = {"delete_paragraph", "replace_text", "delete_text", "insert_text"}

REASON_LABELS = {
    "delete_paragraph_vs_edit": (
        "一方主张删除整段，另一方在同一段内修改词语——按同一版段落标识归组，"
        "判定为重叠冲突，两条原始意见都保留可见"
    ),
    "contradictory_edits": "同一位置给出互不相容的修改方案，无法同时应用",
    "keep_vs_change": "一方主张保留原文，另一方要求改动，意见相反",
    "overlapping_ops": "修改区间重叠且结果不同，无法自动合并",
}

PLACEMENT_LABELS = {
    "reusable": "仍在原位置且锚点一致，可随合并一起应用",
    "moved": "段落标识仍在，但在新版本中的位置变了——单列，不替编辑硬合",
    "text_conflict": "同位置段落文本已变化，原意见锚点对不上——单列，由编辑确认",
    "missing": "新版本中已找不到该段落标识——单列核对",
    "na": "批注/保留类意见，不产生正文改动",
}


def jdumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True)


# ---------------------------------------------------------------------------
# 区间与冲突
# ---------------------------------------------------------------------------

def _interval(ann: dict[str, Any], text_len: int) -> tuple[int, int, bool]:
    """返回 (start, end, whole_paragraph)。insert 是零宽点区间。"""
    kind = ann.get("kind")
    if kind == "delete_paragraph":
        return 0, text_len, True
    start = ann.get("start")
    end = ann.get("end")
    if start is None:
        start = 0
    if end is None:
        end = start if kind == "insert_text" else start
    return int(start), int(end), False


def _same_operation(a: dict[str, Any], b: dict[str, Any]) -> bool:
    """两条意见是否是同一条修改（同人重复或两人一致建议）。"""
    keys = ("kind", "pid", "start", "end", "anchor", "proposed")
    return all(a.get(k) == b.get(k) for k in keys)


def _geometry_overlap(a: dict[str, Any], b: dict[str, Any], text_len: int) -> bool:
    """判断两条修改在段落文本上的作用区间是否重叠。

    - 普通区间按 ``[start, end)`` 判严格相交，相邻不算重叠；
    - insert 视为点：落在另一区间内部（不含边界）才算重叠，
      正好插在替换区间边界上视为可兼容；
    - 两个同点插入视为位置重叠（内容是否冲突再看文案）。
    """
    s1, e1, whole1 = _interval(a, text_len)
    s2, e2, whole2 = _interval(b, text_len)
    if whole1 or whole2:
        return True
    a_point = a.get("kind") == "insert_text" and e1 == s1
    b_point = b.get("kind") == "insert_text" and e2 == s2
    if a_point and b_point:
        return s1 == s2
    if a_point:
        return s2 < s1 < e2
    if b_point:
        return s1 < s2 < e1
    return max(s1, s2) < min(e1, e2)


def conflict_between(a: dict[str, Any], b: dict[str, Any], paragraph_text: str) -> str | None:
    """若两条意见相反/重叠，返回 reason_code；否则返回 None。"""
    ka, kb = a.get("kind"), b.get("kind")
    # 批注永不构成正文冲突
    if ka == "comment" or kb == "comment":
        return None
    # 完全相同的操作 = 一致建议（可能来自两份审校），不是冲突
    if _same_operation(a, b):
        return None

    # 保留 vs 任何改动
    if ka == "keep" and kb in MUTATING_KINDS:
        return "keep_vs_change"
    if kb == "keep" and ka in MUTATING_KINDS:
        return "keep_vs_change"

    # 删整段 vs 段内任何修改：题目明确要求视为重叠
    if ka == "delete_paragraph" and kb in MUTATING_KINDS:
        return "delete_paragraph_vs_edit"
    if kb == "delete_paragraph" and ka in MUTATING_KINDS:
        return "delete_paragraph_vs_edit"

    if ka not in MUTATING_KINDS or kb not in MUTATING_KINDS:
        return None

    if _geometry_overlap(a, b, len(paragraph_text)):
        return "contradictory_edits"
    return None


# ---------------------------------------------------------------------------
# 按同一版段落标识归组 + 并查集聚类
# ---------------------------------------------------------------------------

class _UnionFind:
    def __init__(self, n: int) -> None:
        self.parent = list(range(n))

    def find(self, x: int) -> int:
        while self.parent[x] != x:
            self.parent[x] = self.parent[self.parent[x]]
            x = self.parent[x]
        return x

    def union(self, x: int, y: int) -> None:
        rx, ry = self.find(x), self.find(y)
        if rx != ry:
            self.parent[ry] = rx


def detect_clusters(
    annotations: Iterable[dict[str, Any]],
    paragraph_texts: dict[str, str],
) -> list[dict[str, Any]]:
    """把同一版本内的意见按 ``pid`` 归组，再把有冲突边的意见聚成片段。

    返回每个冲突片段：``{pid, reason_code, reason, members}``。
    一个段落里若有多个互不相关的冲突簇，会产出多个片段。
    """
    by_pid: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for ann in annotations:
        by_pid[ann["pid"]].append(ann)

    clusters: list[dict[str, Any]] = []
    for pid, anns in by_pid.items():
        text = paragraph_texts.get(pid, "")
        uf = _UnionFind(len(anns))
        edge_reasons: dict[tuple[int, int], str] = {}
        for i in range(len(anns)):
            for j in range(i + 1, len(anns)):
                code = conflict_between(anns[i], anns[j], text)
                if code:
                    uf.union(i, j)
                    edge_reasons[(i, j)] = code

        groups: dict[int, list[int]] = defaultdict(list)
        for idx in range(len(anns)):
            groups[uf.find(idx)].append(idx)

        for idxs in groups.values():
            # 只有真正包含冲突边的簇才成为待裁决片段
            codes = {
                edge_reasons[(min(i, j), max(i, j))]
                for i, j in edge_reasons
                if uf.find(i) == uf.find(idxs[0]) and uf.find(j) == uf.find(idxs[0])
            }
            if not codes:
                continue
            # 优先级：删整段冲突最具代表性
            priority = [
                "delete_paragraph_vs_edit",
                "keep_vs_change",
                "contradictory_edits",
                "overlapping_ops",
            ]
            reason_code = next((c for c in priority if c in codes), sorted(codes)[0])
            members = [anns[i] for i in sorted(idxs, key=lambda k: anns[k]["annotation_id"])]
            clusters.append(
                {
                    "pid": pid,
                    "reason_code": reason_code,
                    "reason": REASON_LABELS[reason_code],
                    "members": members,
                    "cluster_key": f"{pid}:" + "|".join(
                        m["annotation_id"] for m in members
                    ),
                }
            )

    clusters.sort(key=lambda c: (c["pid"], c["cluster_key"]))
    return clusters


# ---------------------------------------------------------------------------
# 归一化编辑与跨版本对齐
# ---------------------------------------------------------------------------

def edit_from_annotation(ann: dict[str, Any]) -> dict[str, Any] | None:
    """把一条意见归一化为可应用的编辑描述。comment/keep 返回 None。"""
    kind = ann.get("kind")
    if kind == "delete_paragraph":
        return {"op": "delete_paragraph", "pid": ann["pid"],
                "annotation_id": ann["annotation_id"]}
    if kind in ("replace_text", "delete_text", "insert_text"):
        return {
            "op": kind,
            "pid": ann["pid"],
            "annotation_id": ann["annotation_id"],
            "start": ann.get("start"),
            "end": ann.get("end"),
            "find": ann.get("anchor") or "",
            "replacement": ann.get("proposed") or "",
        }
    return None


def custom_edit_for_fragment(fragment: dict[str, Any], custom_text: str) -> dict[str, Any]:
    """裁决人选择“自定义”时，以片段中被争议的区间为锚点生成编辑。"""
    members = fragment.get("annotations") or fragment.get("members") or []
    anchor_ann = next(
        (m for m in members
         if m.get("kind") in ("replace_text", "delete_text", "insert_text")
         and m.get("start") is not None),
        members[0] if members else {},
    )
    edit = edit_from_annotation(anchor_ann) or {"op": "replace_text", "pid": fragment["pid"]}
    edit["op"] = "replace_text"
    edit["replacement"] = custom_text
    edit["custom"] = True
    return edit


def classify_placement(
    edit: dict[str, Any] | None,
    pid: str,
    source_paragraphs: dict[str, dict[str, Any]],
    target_paragraphs: dict[str, dict[str, Any]],
) -> dict[str, Any]:
    """把基于源版本的决定对齐到目标（最新）版本。

    返回 ``{code, label, applicable}``；只有 ``reusable`` 允许自动应用。
    """
    src = source_paragraphs.get(pid)
    tgt = target_paragraphs.get(pid)
    if edit is None:
        return {"code": "na", "label": PLACEMENT_LABELS["na"], "applicable": False}
    if src is None:
        return {"code": "missing", "label": "源版本中缺少该段落", "applicable": False}
    if tgt is None:
        return {"code": "missing", "label": PLACEMENT_LABELS["missing"], "applicable": False}
    if int(tgt["ord"]) != int(src["ord"]):
        return {
            "code": "moved",
            "label": f"{PLACEMENT_LABELS['moved']}（源位置第 {int(src['ord']) + 1} 段 → "
                     f"新版本第 {int(tgt['ord']) + 1} 段）",
            "applicable": False,
        }

    text = tgt["text"]
    if edit["op"] == "delete_paragraph":
        if text == src["text"]:
            return {"code": "reusable", "label": PLACEMENT_LABELS["reusable"], "applicable": True}
        return {"code": "text_conflict",
                "label": "整段删除决定对应的段落文本在新版本中已被改写",
                "applicable": False}

    start, end = edit.get("start"), edit.get("end")
    if edit["op"] == "insert_text":
        anchor = edit.get("find") or ""
        ok = isinstance(start, int) and 0 <= start <= len(text)
        if ok and anchor:
            ok = text[max(0, start - len(anchor)):start] == anchor
        if ok:
            return {"code": "reusable", "label": PLACEMENT_LABELS["reusable"], "applicable": True}
        return {"code": "text_conflict",
                "label": "插入点前文在新版本中已变化，无法原样落位",
                "applicable": False}

    # replace_text / delete_text：记录的偏移处必须仍是原锚点片段
    anchor = edit.get("find") or ""
    ok = (
        isinstance(start, int) and isinstance(end, int)
        and 0 <= start <= end <= len(text)
        and text[start:end] == anchor
    )
    if ok:
        return {"code": "reusable", "label": PLACEMENT_LABELS["reusable"], "applicable": True}
    return {"code": "text_conflict",
            "label": f"{PLACEMENT_LABELS['text_conflict']}（锚点“{anchor}”在原偏移已不存在）",
            "applicable": False}


def apply_edits_to_text(text: str, edits: list[dict[str, Any]]) -> str:
    """按原始偏移把一组互不重叠的编辑应用到段落文本。

    按 start 倒序切片，保证前面的偏移不受后面替换长度变化影响。
    """
    for edit in sorted(edits, key=lambda e: (e.get("start") is None, -(e.get("start") or 0))):
        op = edit["op"]
        if op == "delete_paragraph":
            raise ValueError("delete_paragraph 应由段落级逻辑处理")
        start, end = int(edit["start"]), int(edit["end"] if edit.get("end") is not None else edit["start"])
        if op == "insert_text":
            text = text[:start] + edit["replacement"] + text[start:]
        elif op == "delete_text":
            if text[start:end] != edit["find"]:
                raise ValueError(f"删除锚点不匹配: {edit['find']!r}")
            text = text[:start] + text[end:]
        elif op == "replace_text":
            if text[start:end] != edit["find"]:
                raise ValueError(f"替换锚点不匹配: {edit['find']!r}（实际 {text[start:end]!r}）")
            text = text[:start] + edit["replacement"] + text[end:]
        else:
            raise ValueError(f"未知编辑类型: {op}")
    return text


# ---------------------------------------------------------------------------
# 计划报告的文本渲染（CLI / 给用户看的最终结论）
# ---------------------------------------------------------------------------

def render_plan_text(plan: dict[str, Any]) -> str:
    out: list[str] = []
    out.append("=" * 72)
    out.append(f"合并计划：{plan['title']}（{plan['article_id']}）")
    out.append(
        f"审校依据版本：{plan['source_version']['version_id']} "
        f"《{plan['source_version']['label']}》"
    )
    out.append(
        f"正文目标版本：{plan['target_version']['version_id']} "
        f"《{plan['target_version']['label']}》"
    )
    out.append("=" * 72)

    out.append("")
    out.append(f"一、可以一起应用（{len(plan['applicable'])} 处）")
    if not plan["applicable"]:
        out.append("  （无）")
    for i, item in enumerate(plan["applicable"], 1):
        out.append(f"  [{i}] {item['key']}  段落 {item['pid']}")
        out.append(f"      改动：{item['change_desc']}")
        out.append(f"      决定来源：{item['provenance_text']}")
        if item.get("fragment_id"):
            out.append(f"      裁决片段：{item['fragment_id']}（裁决人 {item.get('arbiter')}）")
        out.append(f"      落位：{item['placement']['label']}")

    already = plan.get("already_applied", [])
    if already:
        out.append("")
        out.append(f"  已在先前合并中应用（{len(already)} 处，重启后由 applied_items 留痕认出）：")
        for item in already:
            out.append(
                f"    ✓ {item['key']} 段落 {item['pid']} → {item.get('applied_in_version')}"
                f"｜{item['provenance_text']}"
            )

    out.append("")
    out.append(f"二、单列给编辑人工处理（{len(plan['manual'])} 处）")
    if not plan["manual"]:
        out.append("  （无）")
    for i, item in enumerate(plan["manual"], 1):
        out.append(f"  [{i}] {item['key']}  段落 {item['pid']}  [{item['placement']['code']}]")
        out.append(f"      改动：{item['change_desc']}")
        out.append(f"      决定来源：{item['provenance_text']}")
        out.append(f"      原因：{item['placement']['label']}")

    out.append("")
    out.append(f"三、尚未裁决的待处理片段（{len(plan['pending'])} 处）")
    for item in plan["pending"]:
        out.append(f"  - {item['key']} 段落 {item['pid']}：{item['reason']}")
        out.append(f"    原始意见：{item['raw_summary']}")
    if not plan["pending"]:
        out.append("  （无，所有冲突均已有第三次裁决）")

    out.append("")
    out.append(f"四、裁决后不改正文（{len(plan.get('resolved_no_change', []))} 处）")
    if not plan.get("resolved_no_change"):
        out.append("  （无）")
    for item in plan.get("resolved_no_change", []):
        out.append(f"  - {item['key']} 段落 {item['pid']}：{item['provenance_text']}")

    out.append("")
    out.append(f"五、仅批注（不改正文，{len(plan['notes'])} 条）")
    for item in plan["notes"]:
        out.append(f"  - 段落 {item['pid']}｜{item['provenance_text']}：{item['note']}")

    out.append("")
    out.append("-" * 72)
    out.append(plan["conclusion"])
    out.append("=" * 72)
    return "\n".join(out)
