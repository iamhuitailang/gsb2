"""预览合成：棋盘透明底、指定纯色底板、可疑标记叠加、并排对照图。"""

from __future__ import annotations

from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

from .core import Issues

# 标记配色（RGB）
COLOR_DOUBLE_EDGE = (255, 138, 0)    # 橙：疑似双重扣边 / 残留灰圈
COLOR_DOUBTFUL = (255, 0, 255)       # 品红：存疑像素
COLOR_BOTH = (255, 60, 60)           # 红：两类同时命中

DEFAULT_BASE = (86, 120, 168)        # 另一个纯色底板（蓝灰，和纸白差异明显）
BASE_SWATCHES = [
    ("白衬底板", (255, 255, 255)),
    ("浅灰底板", (214, 214, 214)),
    ("蓝灰底板", DEFAULT_BASE),
    ("深蓝底板", (31, 58, 95)),
    ("暖黄底板", (232, 217, 168)),
    ("墨绿底板", (46, 84, 64)),
]

_FONT_CANDIDATES = [
    "/System/Library/Fonts/PingFang.ttc",
    "/System/Library/Fonts/Hiragino Sans GB.ttc",
    "/System/Library/Fonts/STHeiti Medium.ttc",
    "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
]


def load_font(size: int = 20) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for p in _FONT_CANDIDATES:
        if Path(p).exists():
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                continue
    return ImageFont.load_default()


def checkerboard(h: int, w: int, cell: int = 16,
                 c1: tuple[int, int, int] = (203, 203, 203),
                 c2: tuple[int, int, int] = (255, 255, 255)) -> np.ndarray:
    """经典透明底棋盘格。"""
    ys = (np.arange(h) // cell)[:, None]
    xs = (np.arange(w) // cell)[None, :]
    mask = ((ys + xs) % 2).astype(np.uint8)
    bg = np.empty((h, w, 3), np.uint8)
    bg[mask == 0] = c1
    bg[mask == 1] = c2
    return bg


def pack_rgba(out_rgb: np.ndarray, alpha: np.ndarray) -> np.ndarray:
    """把前景色与 float alpha 打包成 uint8 RGBA。"""
    a = np.clip(np.round(alpha * 255.0), 0, 255).astype(np.uint8)
    rgba = np.dstack([
        np.clip(out_rgb, 0, 255).astype(np.uint8),
        a,
    ])
    return rgba


def composite_over(rgba: np.ndarray, base: tuple[int, int, int] | str) -> np.ndarray:
    """把 RGBA 合成到纯色或 'checker' 底板上，返回 RGB uint8。"""
    h, w = rgba.shape[:2]
    if isinstance(base, str) and base == "checker":
        bg = checkerboard(h, w)
    else:
        bg = np.empty((h, w, 3), np.uint8)
        bg[:] = np.asarray(base, np.uint8)
    a = rgba[..., 3:4].astype(np.float32) / 255.0
    rgb = rgba[..., :3].astype(np.float32)
    out = rgb * a + bg.astype(np.float32) * (1.0 - a)
    return np.clip(np.round(out), 0, 255).astype(np.uint8)


def _blend_mask(rgb: np.ndarray, mask: np.ndarray, color: tuple[int, int, int],
                opacity: float) -> np.ndarray:
    if mask is None or not np.any(mask):
        return rgb
    m = (mask.astype(np.float32) * opacity)[..., None]
    col = np.asarray(color, np.float32)
    out = rgb.astype(np.float32) * (1.0 - m) + col * m
    return np.clip(np.round(out), 0, 255).astype(np.uint8)


def overlay_markers(preview_rgb: np.ndarray, issues: Issues,
                   opacity_edge: float = 0.50,
                   opacity_doubt: float = 0.32) -> np.ndarray:
    """在合成预览上叠加可疑标记（半透明着色 + 1px 描边）。"""
    out = preview_rgb.copy()
    both = issues.double_edge & issues.doubtful
    edge_only = issues.double_edge & ~issues.doubtful
    doubt_only = issues.doubtful & ~issues.double_edge

    out = _blend_mask(out, doubt_only, COLOR_DOUBTFUL, opacity_doubt)
    out = _blend_mask(out, edge_only, COLOR_DOUBLE_EDGE, opacity_edge)
    out = _blend_mask(out, both, COLOR_BOTH, 0.6)

    # 描边让标记在浅色/深色底板上都可读
    img = Image.fromarray(out, "RGB")
    draw = ImageDraw.Draw(img)
    for mask, color in ((edge_only, COLOR_DOUBLE_EDGE),
                        (doubt_only, COLOR_DOUBTFUL),
                        (both, COLOR_BOTH)):
        if not np.any(mask):
            continue
        m_img = Image.fromarray((mask.astype(np.uint8) * 255), "L")
        edges = m_img.filter(ImageFilter.MaxFilter(3))
        edge_arr = (np.asarray(edges) > 0) & ~mask
        ys, xs = np.where(edge_arr)
        for x, y in zip(xs.tolist(), ys.tolist()):
            draw.point((x, y), fill=color)
    return np.asarray(img, np.uint8)


def build_preview(rgb_source: np.ndarray, alpha: np.ndarray, out_rgb: np.ndarray,
                  base: tuple[int, int, int] | str = DEFAULT_BASE,
                  issues: Issues | None = None,
                  show_markers: bool = True) -> np.ndarray:
    """一站式预览：打包 RGBA → 合成底板 → 叠加标记。"""
    rgba = pack_rgba(out_rgb, alpha)
    preview = composite_over(rgba, base)
    if issues is not None and show_markers:
        preview = overlay_markers(preview, issues)
    return preview


def draw_label_bar(image_rgb: np.ndarray, text: str,
                  bar_height: int = 34,
                  bg: tuple[int, int, int] = (38, 38, 42),
                  fg: tuple[int, int, int] = (240, 240, 240),
                  font_size: int = 19) -> np.ndarray:
    h, w = image_rgb.shape[:2]
    canvas = np.empty((h + bar_height, w, 3), np.uint8)
    canvas[:bar_height] = bg
    canvas[bar_height:] = image_rgb
    img = Image.fromarray(canvas, "RGB")
    draw = ImageDraw.Draw(img)
    size = font_size
    font = load_font(size)
    # 小尺寸拼图上自动缩字号，避免中文标签被裁掉
    while size > 10 and draw.textlength(text, font=font) > w - 16:
        size -= 1
        font = load_font(size)
    draw.text((8, bar_height // 2 - size // 2 + 1), text, fill=fg, font=font)
    return np.asarray(img, np.uint8)


def side_by_side(left: np.ndarray, right: np.ndarray,
                 left_label: str = "彩扫原图",
                 right_label: str = "透明底预览（棋盘）",
                 divider: int = 8) -> np.ndarray:
    """左右并排对照，顶部各带标签条，中间加分割条。尺寸不齐时以高为准缩放。"""
    lh, lw = left.shape[:2]
    rh, rw = right.shape[:2]
    target_h = max(lh, rh)
    if lh != target_h:
        left = np.asarray(Image.fromarray(left).resize(
            (max(1, round(lw * target_h / lh)), target_h), Image.Resampling.LANCZOS))
        lh, lw = left.shape[:2]
    if rh != target_h:
        right = np.asarray(Image.fromarray(right).resize(
            (max(1, round(rw * target_h / rh)), target_h), Image.Resampling.LANCZOS))
        rh, rw = right.shape[:2]

    lb = draw_label_bar(left, left_label)
    rb = draw_label_bar(right, right_label)
    gap = np.full((lb.shape[0], divider, 3), (20, 20, 24), np.uint8)
    return np.concatenate([lb, gap, rb], axis=1)


def make_marker_legend(issues: Issues) -> np.ndarray:
    """一小块图例条，说明两种标记与像素计数。"""
    lines = [
        f"橙=疑似双重扣边/残留灰圈  {int(issues.double_edge.sum())} px",
        f"品红=存疑像素（参考敏感/偏离混合轴）  {int(issues.doubtful.sum())} px",
    ]
    font = load_font(18)
    pad = 14
    line_h = 26
    w = 620
    h = pad * 2 + line_h * len(lines)
    img = Image.new("RGB", (w, h), (255, 255, 255))
    draw = ImageDraw.Draw(img)
    y = pad
    swatches = [COLOR_DOUBLE_EDGE, COLOR_DOUBTFUL]
    for line, color in zip(lines, swatches):
        draw.rectangle([pad, y + 3, pad + 18, y + 21], fill=color)
        draw.text((pad + 28, y), line, fill=(30, 30, 30), font=font)
        y += line_h
    return np.asarray(img, np.uint8)
