"""虚构样例数据。

主样例 ``seed_canonical`` 构造一条完整故事线：

- 文章《青梧校刊》秋日运动会特辑，v1 是两份审校共同面对的同一版；
- 审校甲（reviewer-a）、审校乙（reviewer-b）各自独立提交，意见互不相见；
- 7 个稳定段落标识 p1..p7，覆盖：
  * p1：两人给出完全相同的改词 → 两份意见一致，可直接应用；
  * p2：甲主张删整段，乙改一个词 → 删整段 vs 段内改词的重叠冲突；
  * p3：两人对同一短语给出不同替换 → 矛盾修改冲突；
  * p4：甲插入细节、乙改另一个词，位置不重叠 → 两条可一起应用；
  * p5：两人对“夕阳”给出不同替换 → 并发竞态裁决片段；
  * p6：甲改词（v2 中该段被挪到结尾）→ 位置变化单列；
  * p7：乙一条批注（v2 中与 p6 互换位置）；
- v2 是编辑后来的新版本：p3/p5 文字被改写（锚点冲突），p6/p7 调序。

``seed_privacy_case`` 单独构造需求 1 的最小场景：草稿互不可见、
未交回意见锚定原版、新版不带走旧意见。
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from .db import remove_db_files
from .storage import Store

# ---------------------------------------------------------------------------
# 主样例常量
# ---------------------------------------------------------------------------

ARTICLE_ID = "art-autumn"
ARTICLE_TITLE = "《青梧校刊》秋日运动会特辑（虚构试审样例）"
V1 = "art-autumn-v1"
V2 = "art-autumn-v2"

T_ARTICLE = "2026-11-20T10:00:00+08:00"
T_V1 = "2026-12-01T09:00:00+08:00"
T_REVIEWS = "2026-12-02T14:05:00+08:00"
T_SUBMIT = "2026-12-02T17:40:00+08:00"
T_V2 = "2026-12-03T11:20:00+08:00"

V1_PARAGRAPHS: list[dict[str, Any]] = [
    {"pid": "p1", "ord": 0, "text": "九月的风掠过操场，带着桂花的香气。"},
    {"pid": "p2", "ord": 1,
     "text": "运动会在周五下午准时开始。各班同学排着整齐的队伍，口号声响彻校园。"},
    {"pid": "p3", "ord": 2,
     "text": "接力赛是最激动人心的项目。最后一棒的李明像一阵风，超过了前面的对手。"},
    {"pid": "p4", "ord": 3,
     "text": "看台上的欢呼声一浪高过一浪。班长小林忙着给运动员递水，嗓子都喊哑了。"},
    {"pid": "p5", "ord": 4,
     "text": "夕阳把教学楼的影子拉得很长。大家约定，明年还要一起站上跑道。"},
    {"pid": "p6", "ord": 5, "text": "秋风里，每一张笑脸都被相机定格。"},
    {"pid": "p7", "ord": 6, "text": "（校刊记者团 供稿）"},
]

# v2：p3、p5 文字被编辑改写；结尾 p6/p7 互换位置（p6 由 ord5 → ord6）
V2_PARAGRAPHS: list[dict[str, Any]] = [
    {"pid": "p1", "ord": 0, "text": V1_PARAGRAPHS[0]["text"]},
    {"pid": "p2", "ord": 1, "text": V1_PARAGRAPHS[1]["text"]},
    {"pid": "p3", "ord": 2,
     "text": "接力赛是最激动人心的项目。最后一棒的李明像风一样冲了出去，超过了前面的对手。"},
    {"pid": "p4", "ord": 3, "text": V1_PARAGRAPHS[3]["text"]},
    {"pid": "p5", "ord": 4,
     "text": "落日把教学楼的影子拉得很长。大家约定，明年还要一起站上跑道。"},
    {"pid": "p7", "ord": 5, "text": V1_PARAGRAPHS[6]["text"]},
    {"pid": "p6", "ord": 6, "text": V1_PARAGRAPHS[5]["text"]},
]

REVIEWER_A = ("reviewer-a", "审校甲·林岚")
REVIEWER_B = ("reviewer-b", "审校乙·周舟")
ARBITER_CHEN = ("arbiter-chen", "第三审校·陈主编")


def span(text: str, needle: str) -> tuple[int, int]:
    """返回 needle 在 text 中的 [start, end) 偏移（找不到直接报错，便于种子自检）。"""
    start = text.index(needle)
    return start, start + len(needle)


def _insert_point_after(text: str, anchor: str) -> int:
    return text.index(anchor) + len(anchor)


def seed_canonical(db_path: str | Path, force: bool = False) -> dict[str, Any]:
    """写入主样例。force=True 时先删除旧库文件。返回样例坐标与预期。"""
    path = str(db_path)
    if force:
        remove_db_files(path)
    store = Store(path)
    try:
        if store.get_article(ARTICLE_ID) is not None:
            return {"db_path": path, "already_seeded": True, "article_id": ARTICLE_ID}

        store.create_article(ARTICLE_ID, ARTICLE_TITLE, created_at=T_ARTICLE)
        store.create_version(
            ARTICLE_ID, V1, 1, "初校原稿（两份审校共同面对的同一版）",
            V1_PARAGRAPHS,
            note="审校甲、审校乙各自独立审这一版，交回前互不可见。",
            created_at=T_V1,
        )
        store.create_version(
            ARTICLE_ID, V2, 2, "编辑修订版 v2（排版调序 + 文字改动）",
            V2_PARAGRAPHS,
            note="编辑在合并审校意见之前自行修订：p3/p5 改写，p6/p7 调序。",
            created_at=T_V2,
        )

        rid_a = "rev-autumn-a"
        rid_b = "rev-autumn-b"
        store.create_review(
            rid_a, ARTICLE_ID, V1, REVIEWER_A[0], REVIEWER_A[1],
            status="draft", created_at=T_REVIEWS,
        )
        store.submit_review(rid_a, submitted_at=T_SUBMIT)
        store.create_review(
            rid_b, ARTICLE_ID, V1, REVIEWER_B[0], REVIEWER_B[1],
            status="draft", created_at=T_REVIEWS,
        )
        store.submit_review(rid_b, submitted_at=T_SUBMIT)

        p1 = V1_PARAGRAPHS[0]["text"]
        p2 = V1_PARAGRAPHS[1]["text"]
        p3 = V1_PARAGRAPHS[2]["text"]
        p4 = V1_PARAGRAPHS[3]["text"]
        p5 = V1_PARAGRAPHS[4]["text"]
        p6 = V1_PARAGRAPHS[5]["text"]

        # ---- 审校甲的 6 条意见 ----
        s, e = span(p1, "掠过")
        store.add_annotation(
            annotation_id="ann-a1", review_id=rid_a, version_id=V1, pid="p1",
            kind="replace_text", start=s, end=e, anchor="掠过", proposed="吹过",
            note="“风吹过操场”比“风掠过操场”更贴合校刊语气。", created_at=T_REVIEWS,
        )
        store.add_annotation(
            annotation_id="ann-a2", review_id=rid_a, version_id=V1, pid="p2",
            kind="delete_paragraph",
            note="第二段的开场与第三段接力描写都写运动会，建议整段删除以免拖沓。",
            created_at=T_REVIEWS,
        )
        s, e = span(p3, "像一阵风")
        store.add_annotation(
            annotation_id="ann-a3", review_id=rid_a, version_id=V1, pid="p3",
            kind="replace_text", start=s, end=e, anchor="像一阵风",
            proposed="如离弦之箭", note="速度比喻建议用“离弦之箭”。", created_at=T_REVIEWS,
        )
        ins = _insert_point_after(p4, "递水")
        store.add_annotation(
            annotation_id="ann-a4", review_id=rid_a, version_id=V1, pid="p4",
            kind="insert_text", start=ins, end=ins, anchor="递水", proposed="和毛巾",
            note="递水时补“和毛巾”，画面更具体。", created_at=T_REVIEWS,
        )
        s, e = span(p5, "夕阳")
        store.add_annotation(
            annotation_id="ann-a5", review_id=rid_a, version_id=V1, pid="p5",
            kind="replace_text", start=s, end=e, anchor="夕阳", proposed="残阳",
            note="“残阳”比“夕阳”更有运动场收尾的氛围。", created_at=T_REVIEWS,
        )
        s, e = span(p6, "秋风里")
        store.add_annotation(
            annotation_id="ann-a6", review_id=rid_a, version_id=V1, pid="p6",
            kind="replace_text", start=s, end=e, anchor="秋风里", proposed="秋风中",
            note="“秋风中”是更常用的搭配。", created_at=T_REVIEWS,
        )

        # ---- 审校乙的 6 条意见（其中 b1 与 a1 完全一致）----
        s1, e1 = span(p1, "掠过")
        store.add_annotation(
            annotation_id="ann-b1", review_id=rid_b, version_id=V1, pid="p1",
            kind="replace_text", start=s1, end=e1, anchor="掠过", proposed="吹过",
            note="与甲独立得出相同修改：“掠过”改“吹过”。", created_at=T_REVIEWS,
        )
        s, e = span(p2, "准时")
        store.add_annotation(
            annotation_id="ann-b2", review_id=rid_b, version_id=V1, pid="p2",
            kind="replace_text", start=s, end=e, anchor="准时", proposed="如期",
            note="只改一个词：“准时开始”改“如期开始”，更书面。", created_at=T_REVIEWS,
        )
        s, e = span(p3, "像一阵风")
        store.add_annotation(
            annotation_id="ann-b3", review_id=rid_b, version_id=V1, pid="p3",
            kind="replace_text", start=s, end=e, anchor="像一阵风",
            proposed="似一道闪电", note="同样改这个比喻，建议“似一道闪电”。",
            created_at=T_REVIEWS,
        )
        s, e = span(p4, "嗓子都喊哑了")
        store.add_annotation(
            annotation_id="ann-b4", review_id=rid_b, version_id=V1, pid="p4",
            kind="replace_text", start=s, end=e, anchor="嗓子都喊哑了",
            proposed="嗓子都喊得沙哑", note="口语表达微调，不影响甲在同段的插入。",
            created_at=T_REVIEWS,
        )
        s, e = span(p5, "夕阳")
        store.add_annotation(
            annotation_id="ann-b5", review_id=rid_b, version_id=V1, pid="p5",
            kind="replace_text", start=s, end=e, anchor="夕阳", proposed="落日",
            note="建议“落日”，与后一句“影子”意境更合。", created_at=T_REVIEWS,
        )
        store.add_annotation(
            annotation_id="ann-b7", review_id=rid_b, version_id=V1, pid="p7",
            kind="comment",
            note="落款请补本期期号与责编姓名。", created_at=T_REVIEWS,
        )

        return {
            "db_path": path,
            "article_id": ARTICLE_ID,
            "source_version": V1,
            "target_version": V2,
            "expected_conflict_pids": ["p2", "p3", "p5"],
            "expected_direct_pids": ["p1", "p4", "p6"],
            "identities": {
                "reviewer_a": REVIEWER_A[1],
                "reviewer_b": REVIEWER_B[1],
                "arbiter_chen": ARBITER_CHEN[1],
            },
        }
    finally:
        store.close()


# ---------------------------------------------------------------------------
# 需求 1 的最小隐私/锚定场景
# ---------------------------------------------------------------------------

PRIVACY_ARTICLE = "art-privacy"
PRIVACY_V1 = "art-privacy-v1"
PRIVACY_V2 = "art-privacy-v2"


def seed_privacy_case(db_path: str | Path, force: bool = False) -> dict[str, Any]:
    """构造“草稿互不可见 + 新版后未交意见停在原版”的演示数据。"""
    path = str(db_path)
    if force:
        remove_db_files(path)
    store = Store(path)
    try:
        if store.get_article(PRIVACY_ARTICLE) is not None:
            return {"db_path": path, "already_seeded": True}

        store.create_article(PRIVACY_ARTICLE, "读书节报道（隐私与版本锚定演示）",
                             created_at="2026-12-01T08:00:00+08:00")
        store.create_version(
            PRIVACY_ARTICLE, PRIVACY_V1, 1, "初校版",
            [
                {"pid": "q1", "ord": 0, "text": "读书节在图书馆前的广场开幕。"},
                {"pid": "q2", "ord": 1,
                 "text": "同学们带去了自己最喜欢的书。"},
                {"pid": "q3", "ord": 2,
                 "text": "午后的分享会排在阶梯教室。"},
            ],
            created_at="2026-12-01T09:00:00+08:00",
        )
        # 甲先建了草稿并写下意见，但始终没交回
        store.create_review(
            "rev-pa", PRIVACY_ARTICLE, PRIVACY_V1, "reviewer-a", "审校甲·林岚",
            status="draft", created_at="2026-12-02T10:00:00+08:00",
        )
        store.add_annotation(
            annotation_id="ann-pa1", review_id="rev-pa", version_id=PRIVACY_V1,
            pid="q2", kind="delete_paragraph",
            note="草稿想法：觉得 q2 多余（未交回）。",
            created_at="2026-12-02T10:05:00+08:00",
        )
        # 甲交回之前，编辑先出了 v2（q3 改写）
        store.create_version(
            PRIVACY_ARTICLE, PRIVACY_V2, 2, "编辑新版（q3 改写）",
            [
                {"pid": "q1", "ord": 0, "text": "读书节在图书馆前的广场开幕。"},
                {"pid": "q2", "ord": 1,
                 "text": "同学们带去了自己最喜欢的书。"},
                {"pid": "q3", "ord": 2,
                 "text": "午后的读书分享会移到了阶梯教室。"},
            ],
            note="仅 q3 文字变化。",
            created_at="2026-12-02T11:00:00+08:00",
        )
        # 乙也在 v1 上建草稿
        store.create_review(
            "rev-pb", PRIVACY_ARTICLE, PRIVACY_V1, "reviewer-b", "审校乙·周舟",
            status="draft", created_at="2026-12-02T12:00:00+08:00",
        )
        text_q2 = "同学们带去了自己最喜欢的书。"
        s, e = span(text_q2, "最喜欢")
        store.add_annotation(
            annotation_id="ann-pb1", review_id="rev-pb", version_id=PRIVACY_V1,
            pid="q2", kind="replace_text", start=s, end=e, anchor="最喜欢",
            proposed="心爱", note="草稿想法：换个词（未交回）。",
            created_at="2026-12-02T12:10:00+08:00",
        )
        return {
            "db_path": path,
            "article_id": PRIVACY_ARTICLE,
            "v1": PRIVACY_V1,
            "v2": PRIVACY_V2,
            "draft_annotation": "ann-pa1",
        }
    finally:
        store.close()
