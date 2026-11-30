"""starstack — 本地夜景叠帧(星轨)工具。

只依赖 numpy / Pillow, 所有合成素材均由程序画出。
核心规则见 :mod:`starstack.stack` 文档字符串。
"""

__version__ = "1.0.0"

from .stack import TIE_RULE, lightening_stack
from .geometry import (
    bresenham,
    normalize_rect,
    rasterize_rects,
    rasterize_regions,
    rect_around_segment,
)
from .project import (
    add_exclusion,
    clear_exclusions,
    load_project,
    new_project,
    resolve_frame_path,
    save_project,
)

__all__ = [
    "__version__",
    "TIE_RULE",
    "lightening_stack",
    "bresenham",
    "normalize_rect",
    "rasterize_rects",
    "rasterize_regions",
    "rect_around_segment",
    "new_project",
    "load_project",
    "save_project",
    "add_exclusion",
    "clear_exclusions",
    "resolve_frame_path",
]
