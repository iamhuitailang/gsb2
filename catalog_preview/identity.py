"""识别值(缓存 ETag)计算。

识别值不是单纯对预览文本取哈希, 而是把请求条件(样册编号、纸型、语言、
纸型设置版本)和实际文本一起拼进规范材料后再取 SHA-256:

    SHA256("catalog-preview-v1" | 编号 | 纸型 | 语言 | 设置版本 | 文本)

因此:
* 文本变了, 识别值一定变;
* 语言(或纸型、样册)变了, 即使文本偶然相同, 识别值也不同 —— 从机制上
  保证改语言后无法拿另一语言的识别值抵用;
* 同一条件、同一文本在任何机器、任何时间算出的识别值都一致, 重启后
  仍可校验。
"""

from __future__ import annotations

import hashlib

# 单元分隔符, 避免各字段拼接时出现歧义。
_SEP = b"\x1f"
_PREFIX = b"catalog-preview-v1"


def compute_tag(
    catalog: str,
    paper: str,
    language: str,
    settings_revision: int,
    content: str,
) -> str:
    """根据请求条件与实际预览文本计算识别值。"""
    material = _SEP.join(
        [
            _PREFIX,
            str(catalog).encode("utf-8"),
            str(paper).encode("utf-8"),
            str(language).encode("utf-8"),
            str(int(settings_revision)).encode("ascii"),
            content.encode("utf-8"),
        ]
    )
    return hashlib.sha256(material).hexdigest()
