"""本地样册预览服务。

对外提供按样册编号 / 纸型 / 语言查询预览的 HTTP 接口, 并为每份预览返回
可用于缓存校验的识别值(ETag)。
"""

from .identity import compute_tag
from .service import (
    GenerationError,
    NotFoundError,
    PreviewError,
    PreviewResult,
    PreviewService,
    SUPPORTED_LANGUAGES,
)

__all__ = [
    "compute_tag",
    "GenerationError",
    "NotFoundError",
    "PreviewError",
    "PreviewResult",
    "PreviewService",
    "SUPPORTED_LANGUAGES",
]
