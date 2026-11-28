"""像素宽高比(PAR/SAR)核对与规范化工具。

术语:
- SAR (sample aspect ratio): 单个像素的宽高比, 本工具中 PAR 与 SAR 同义。
- DAR (display aspect ratio): 显示画幅比, DAR = (宽/高) * SAR。
- 方形像素: SAR = 1:1。
"""

__all__ = ["probe", "geometry", "normalize", "preview", "render", "detect", "verify", "report"]
