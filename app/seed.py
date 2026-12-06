"""内置的一组短文本修订。

模拟产品文档「修订历史」页在首次启动时已有的编辑过程：每次修订都基于上一个
版本顺序提交，编辑器一上来就能体验续读、分页和冲突场景。

位置不手工硬编码，而是在当前文本里找锚点定位，避免多次插入后坐标漂移。
"""

from __future__ import annotations

from .store import RevisionStore

PRODUCT_DOC_ID = "product-doc"

# (author, 锚点, delete, replace, 说明)；锚点为 None 表示插到文末
SEED_REVISIONS = [
    ("alice", "", 0, "产品需求文档 v1\n", "建立文档标题"),
    ("alice", "v1", 0, "（草案）", "标题标注草案"),
    ("bob", None, 0, "一、背景\n本页面记录文档的全部修订历史。", "补充背景章节"),
    ("alice", "需求", 2, "功能", "措辞调整：需求 -> 功能"),
    ("bob", None, 0, "编辑器断线重连后可从上次位置继续同步。", "补充重连场景"),
    ("carol", "修订历史", 4, "修订记录", "术语统一：修订历史 -> 修订记录"),
]


def _locate(text: str, anchor: str | None) -> int:
    if anchor is None or anchor == "":
        return len(text) if anchor is None else 0
    position = text.find(anchor)
    if position < 0:
        raise RuntimeError(f"内置修订锚点 {anchor!r} 在当前文本中找不到：{text!r}")
    return position


def seed_if_empty(store: RevisionStore) -> bool:
    """数据库全新时写入内置修订；已初始化过（服务重启）则跳过。"""
    existing = {d["doc_id"] for d in store.list_documents()}
    if PRODUCT_DOC_ID in existing:
        return False

    store.create_document(PRODUCT_DOC_ID, content="", retain=100)
    base_seq = 0
    text = ""
    for author, anchor, delete, replace, _note in SEED_REVISIONS:
        position = _locate(text, anchor)
        if delete:  # 锚点即被替换的旧词，校验长度一致
            assert text[position:position + delete] == anchor
        revision = store.submit(
            PRODUCT_DOC_ID,
            base_seq=base_seq,
            edits=[{"position": position, "delete": delete, "replace": replace}],
            author=author,
        )
        text = text[:position] + replace + text[position + delete:]
        assert revision["content"] == text
        base_seq = revision["seq"]
    return True
