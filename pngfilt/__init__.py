"""pngfilt: 查看并重写 PNG 逐行滤波器（filter type）选择的小工具。

只支持非隔行、8 位、灰度（color type 0）或 RGB（color type 2）PNG。
解析/滤波/重写全部用标准库实现，Pillow 仅作为独立图片库用于回读验证。
"""

from .png_io import PngImage, UnsupportedPng, PngFormatError, read_png, write_png
from .filters import (
    FILTER_NAMES,
    FILTER_CODES,
    paeth,
    unfilter,
    filter_scanline,
    build_filtered,
    adaptive_choices,
    residual_stats,
)

__all__ = [
    "PngImage",
    "UnsupportedPng",
    "PngFormatError",
    "read_png",
    "write_png",
    "FILTER_NAMES",
    "FILTER_CODES",
    "paeth",
    "unfilter",
    "filter_scanline",
    "build_filtered",
    "adaptive_choices",
    "residual_stats",
]
