"""预览渲染层: 把通道和分析报告渲染成 RGB 图像。全部是纯函数, 不依赖 tkinter。"""

from __future__ import annotations

import numpy as np
from PIL import Image, ImageDraw

from . import core

# 四个通道在叠加层里的标识色
CHANNEL_COLORS = {
    "C": (0, 190, 200),
    "M": (225, 0, 175),
    "Y": (235, 195, 0),
    "K": (245, 245, 245),
}
FLAG_ALPHA = 0.5

VIEW_MODES = ("composite", "C", "M", "Y", "K", "total")
VIEW_MODE_LABELS = ("合成效果", "青 C", "品红 M", "黄 Y", "黑 K", "总墨量热力图")
OVERLAY_MODES = ("none", "exceed", "changed", "unresolved", "drop")
OVERLAY_LABELS = ("无叠加", "超额区域(按通道着色)", "已改动区域", "未解决超额", "掉墨过多警示")


def _to_rgb(gray_or_rgb: np.ndarray) -> np.ndarray:
    if gray_or_rgb.ndim == 2:
        return np.repeat(gray_or_rgb[:, :, None], 3, axis=2)
    return gray_or_rgb


def render_base(plates: np.ndarray, view_mode: str, limit: float) -> np.ndarray:
    """渲染底图: 合成 / 单通道灰度 / 总墨量热力图。"""
    if view_mode == "composite":
        return core.composite_rgb(plates)
    if view_mode in core.CHANNELS:
        idx = core.CHANNELS.index(view_mode)
        gray = 255.0 * (1.0 - np.clip(plates[idx], 0.0, 100.0) / 100.0)
        return _to_rgb(np.rint(gray).astype(np.uint8))
    if view_mode == "total":
        total = plates.sum(axis=0)
        # 0 -> 深蓝, 上限 -> 黄; 超过上限的像素统一标红
        ramp = np.array([
            [18, 32, 92],     # 0
            [28, 130, 170],
            [90, 185, 120],
            [240, 200, 60],   # 上限
        ], dtype=np.float64)
        red = np.array([225, 55, 55], dtype=np.float64)
        t = np.clip(total / max(limit, 1.0), 0.0, 1.0)
        pos = t * (len(ramp) - 1)
        lo = np.floor(pos).astype(int)
        hi = np.minimum(np.ceil(pos).astype(int), len(ramp) - 1)
        frac = (pos - lo)[:, :, None]
        rgb = ramp[lo] * (1.0 - frac) + ramp[hi] * frac
        rgb[total > limit + core.EPS] = red
        return np.rint(rgb).clip(0, 255).astype(np.uint8)
    raise ValueError(f"未知视图: {view_mode}")


def _blend(base: np.ndarray, mask: np.ndarray, color_rgb: np.ndarray,
           alpha: float) -> np.ndarray:
    out = base.astype(np.float64)
    sel = mask[:, :, None]
    out[sel.repeat(3, axis=2)] = (
        out * (1.0 - alpha) + color_rgb * alpha
    )[sel.repeat(3, axis=2)]
    return np.rint(out).clip(0, 255).astype(np.uint8)


def _edge_mask(mask: np.ndarray) -> np.ndarray:
    """取掩码的外轮廓(四邻域), 用于给整片标注加一圈描边。"""
    m = mask.astype(bool)
    eroded = m.copy()
    eroded[1:, :] &= m[:-1, :]
    eroded[:-1, :] &= m[1:, :]
    eroded[:, 1:] &= m[:, :-1]
    eroded[:, :-1] &= m[:, 1:]
    return m & ~eroded


def _contribution_edge_color(contributions: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """取超额区域的轮廓像素, 轮廓色按该像素涉及的通道混合。

    一个连通区域内各像素涉及的通道通常一致, 因此整圈描边呈现一种颜色;
    四通道全涉及 -> 白, 只涉及 C -> 青, 涉及 C/M -> 青与品红混合, 以此类推。
    """
    edge = _edge_mask(contributions.any(axis=0))
    colors = np.array([CHANNEL_COLORS[ch] for ch in core.CHANNELS], dtype=np.float64)
    sums = contributions.sum(axis=0).clip(min=1)
    mixed = np.einsum("ihw,ij->hwj", contributions.astype(np.float64), colors)
    mixed /= sums[:, :, None]
    return mixed, edge


def _draw_rects(rgb: np.ndarray, rects, outline=(255, 80, 80), width: int = 1) -> np.ndarray:
    if not rects:
        return rgb
    img = Image.fromarray(rgb)
    draw = ImageDraw.Draw(img)
    for rect in rects:
        draw.rectangle(tuple(rect), outline=outline, width=width)
    return np.asarray(img)


def render_report(plates: np.ndarray, report: core.Report, view_mode: str,
                  overlay_mode: str, protected_rects: list | None = None,
                  highlight_rect: tuple | None = None) -> np.ndarray:
    """按当前视图与叠加模式渲染一帧预览。"""
    base = render_base(plates, view_mode, report.limit)
    protected_rects = protected_rects or []

    if overlay_mode == "exceed":
        # 区域内部统一红色警示, 保证深底色上也醒目
        base = _blend(base, report.exceed_mask,
                      np.array([255, 45, 45], dtype=np.float64), 0.45)
        # 一圈描边, 颜色按造成超额的通道混合
        edge_rgb, edge_hit = _contribution_edge_color(report.contributions)
        base = _blend(base, edge_hit, edge_rgb, 0.95)
    elif overlay_mode == "changed":
        base = _blend(base, report.changed_mask,
                      np.array([255, 165, 0], dtype=np.float64), FLAG_ALPHA)
        base = _blend(base, _edge_mask(report.changed_mask),
                      np.array([255, 230, 150], dtype=np.float64), 0.8)
    elif overlay_mode == "unresolved":
        base = _blend(base, report.unresolved_mask,
                      np.array([255, 40, 40], dtype=np.float64), FLAG_ALPHA)
        base = _blend(base, _edge_mask(report.unresolved_mask),
                      np.array([255, 255, 255], dtype=np.float64), 0.9)
    elif overlay_mode == "drop":
        base = _blend(base, report.drop_warn_mask,
                      np.array([190, 70, 230], dtype=np.float64), FLAG_ALPHA)
        base = _blend(base, _edge_mask(report.drop_warn_mask),
                      np.array([240, 220, 255], dtype=np.float64), 0.9)

    # 保护区一律画框, 列表里选中的未解决区域用黄框高亮
    base = _draw_rects(base, protected_rects, outline=(255, 90, 90))
    if highlight_rect is not None:
        base = _draw_rects(base, [highlight_rect], outline=(255, 255, 0), width=2)
    return base


def to_pil(rgb: np.ndarray) -> Image.Image:
    return Image.fromarray(rgb, mode="RGB")
