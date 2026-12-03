"""虚构演示夹具：全部册号、卷号、帧号、抄找编号均为编造，不对应任何真实档案。

夹具刻意把题面第 5 条的样例做成完整业务闭环：

- 虚构册号 ``CE-46875``（《接头重拍演示册》），册内页码 1–14。
- 第一卷 ``R1`` 固定帧位 1–12，帧号段首尾相接：
  - ``R1-S1`` 帧 1–2   → 册页 1–2（正常）
  - ``R1-S2`` 帧 3–8   → 册页 3–8（**缺段**：胶片缺失，帧位 F03–F08 保留，旧抄找号留存）
  - ``R1-S3`` 帧 9–12  → 册页 3–6（卷尾接头重拍段；**帧 9 对应第 3 页**）
- 第二卷 ``R2`` 固定帧位 1–12：
  - ``R2-S1`` 帧 1–4   → 册页 3–6（卷首接头重拍段；**帧 1 对应第 3 页**，与 R1:F09 是同一张纸）
  - ``R2-S2`` 帧 5–12  → 册页 7–14（正文续段）

公布批次 B1（旧批注索引 · 1987 抄找本）对第 3 页确认的首选是 ``R1:F09``，
``R2:F01`` 作为另一份副本可追踪。后续更正把 ``R1:F09`` 标记缺失后，
B2 的首选变为 ``R2:F01``，而 B1 快照永远保留 ``R1:F09`` 的原记录。
"""

from __future__ import annotations

import copy
from typing import Any

BOOK_ID = "CE-46875"
BOOK_TITLE = "接头重拍演示册（虚构）"
BOOK_CATALOG_NO = "虚构册号 · 甲字第 46875 号"
BOOK_PAGE_TOTAL = 14

REEL_R1 = "R1"
REEL_R2 = "R2"

PAGE_KEY = f"{BOOK_ID}:3"
COPY_R1F9 = "CP-P3-R1F9"
COPY_R2F1 = "CP-P3-R2F1"

# 题面固定样例锚点
ANCHOR_R1_FRAME9_PAGE = 3
ANCHOR_R2_FRAME1_PAGE = 3

BATCH_B1 = "B1"
BATCH_B1_LABEL = "B1 · 旧批注索引公布版（1987 抄找本）"
BATCH_B1_SUBMITTER = "旧批注索引（1987 年公布）"

# 两个互相冲突的更正提交人（演示用虚构角色）
SUBMITTER_A = "归档员·甲"
SUBMITTER_B = "归档员·乙"

CORRECTION_C1_TITLE = "补录第二卷卷首重拍（R2:F01）：R1:F09 复核判缺，第3页改首选 R2:F01"
CORRECTION_C2_TITLE = "依旧批注索引维持原判定：R1:F09 完好仍为首选，R2:F01 疑为接头重复"


def _legacy(code: str) -> str:
    return code


def build_baseline_state() -> dict[str, Any]:
    """返回 B1 公布时的完整查询状态（纯数据，可 JSON 序列化、可深拷贝）。"""
    state: dict[str, Any] = {
        "schema": "film-index/1",
        "fictional": True,
        "books": [
            {
                "book_id": BOOK_ID,
                "title": BOOK_TITLE,
                "catalog_no": BOOK_CATALOG_NO,
                "page_total": BOOK_PAGE_TOTAL,
                "note": "本接口为任务演示而造的虚构册，册号/题名/页码均不指向真实馆藏。",
            }
        ],
        "reels": [
            {
                "reel_id": REEL_R1,
                "label": "第一卷（甲卷）",
                "frame_count": 12,
                "note": "帧号为卷内固定帧位 1–12；卷尾 R1-S3 为接头重拍段。",
            },
            {
                "reel_id": REEL_R2,
                "label": "第二卷（乙卷）",
                "frame_count": 12,
                "note": "帧号为卷内固定帧位 1–12；卷首 R2-S1 为接头重拍段。",
            },
        ],
        # 帧号段：frame_start..frame_end 为固定帧位（含端点），
        # page_start 是 frame_start 对应的册内页码，段内一帧对一页连续递增。
        "segments": [
            {
                "segment_id": "R1-S1",
                "reel_id": REEL_R1,
                "frame_start": 1,
                "frame_end": 2,
                "page_start": 1,
                "status": "ok",
                "note": "第一卷正文起段，帧 1–2 对应册页 1–2。",
            },
            {
                "segment_id": "R1-S2",
                "reel_id": REEL_R1,
                "frame_start": 3,
                "frame_end": 8,
                "page_start": 3,
                "status": "missing",
                "note": "原片缺段：帧位 F03–F08 保留不重排，旧抄找编号继续留存备查。",
            },
            {
                "segment_id": "R1-S3",
                "reel_id": REEL_R1,
                "frame_start": 9,
                "frame_end": 12,
                "page_start": 3,
                "status": "ok",
                "note": "第一卷卷尾接头重拍段：帧9=第3页、帧10=第4页、帧11=第5页、帧12=第6页。",
            },
            {
                "segment_id": "R2-S1",
                "reel_id": REEL_R2,
                "frame_start": 1,
                "frame_end": 4,
                "page_start": 3,
                "status": "ok",
                "note": "第二卷卷首接头重拍段：帧1=第3页（与 R1:F09 为同一张纸）、帧2–4=第4–6页。",
            },
            {
                "segment_id": "R2-S2",
                "reel_id": REEL_R2,
                "frame_start": 5,
                "frame_end": 12,
                "page_start": 7,
                "status": "ok",
                "note": "第二卷正文续段：帧5–12 对应册页 7–14。",
            },
        ],
        # 缺段内每个保留帧位的旧抄找编号（缺帧也不丢编号）。
        "frame_legacy_codes": {
            "R1:3": _legacy("CZ-46875/R1/F03"),
            "R1:4": _legacy("CZ-46875/R1/F04"),
            "R1:5": _legacy("CZ-46875/R1/F05"),
            "R1:6": _legacy("CZ-46875/R1/F06"),
            "R1:7": _legacy("CZ-46875/R1/F07"),
            "R1:8": _legacy("CZ-46875/R1/F08"),
        },
        # 同一册页的副本/著录记录。第 3 页在 B1 恰有两份副本。
        "copies": [
            {
                "copy_id": COPY_R1F9,
                "book_id": BOOK_ID,
                "page": 3,
                "reel_id": REEL_R1,
                "frame": 9,
                "legacy_code": "CZ-46875/R1/F09",
                "index_edition": "旧批注索引 · 1987 抄找本（B1 公布版）",
                "kind": "joint_reshoot_tail",
                "status": "recorded",
                "source_note": "第一卷末尾接头重拍帧；旧批注索引著录的调片首选。",
                "created_batch": BATCH_B1,
            },
            {
                "copy_id": COPY_R2F1,
                "book_id": BOOK_ID,
                "page": 3,
                "reel_id": REEL_R2,
                "frame": 1,
                "legacy_code": "CZ-46875/R2/F01",
                "index_edition": "旧批注索引 · 1987 抄找本（B1 公布版）",
                "kind": "joint_reshoot_head",
                "status": "recorded",
                "source_note": "第二卷开头接头重拍帧；与第一卷帧9调出的是同一张纸。",
                "created_batch": BATCH_B1,
            },
        ],
        # 各册页在该批次“当时确认”的首选顺序（copy_id 有序，rank 从 1 开始）。
        "preferences": {
            PAGE_KEY: [COPY_R1F9, COPY_R2F1],
        },
        # 更正操作对帧状态的显式覆盖（如 B2 把 R1:9 标记为缺失）。
        # key = "卷号:帧号"，value = {"status": "missing", "reason": ..., "marked_batch": ...}
        "frame_status_overrides": {},
        # 尚未裁决的线索冲突（矛盾更正被拒后在此保留，不抹掉任何一方）。
        "clue_conflicts": [],
    }
    return state


def baseline_state() -> dict[str, Any]:
    """返回基线状态的深拷贝，避免调用方污染夹具。"""
    return copy.deepcopy(build_baseline_state())
