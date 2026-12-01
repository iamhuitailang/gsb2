"""服务层异常类型。"""

from __future__ import annotations


class PreviewError(Exception):
    """预览服务错误基类。"""


class NotFoundError(PreviewError):
    """样册 / 纸型 / 语言不存在。HTTP 层映射为 404。"""


class GenerationError(PreviewError):
    """预览生成失败(可重试)。HTTP 层映射为 503。"""
