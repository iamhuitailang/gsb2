"""在平铺图上绘制疑点标记，并导出标记版与干净版。"""
from __future__ import annotations

import io

import numpy as np
from PIL import Image, ImageDraw, ImageFont

COLOR_COLOR = (220, 70, 60)       # 颜色跳变：红
ORI_COLOR = (40, 110, 210)        # 走向不连续：蓝
LIMITED_COLOR = (150, 150, 150)   # 证据有限：灰
SEAM_BASE = (120, 120, 120, 90)
LEGEND_H = 64

# 中文字体候选路径（macOS / Linux / Windows），找不到就退回 PIL 默认字体
_FONT_CANDIDATES = [
    "/System/Library/Fonts/Hiragino Sans GB.ttc",
    "/System/Library/Fonts/STHeiti Medium.ttc",
    "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
    "/System/Library/Fonts/Supplemental/Songti.ttc",
    "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc",
    "C:/Windows/Fonts/msyh.ttc",
    "C:/Windows/Fonts/simhei.ttf",
]


def _load_font(size: int = 13):
    for path in _FONT_CANDIDATES:
        try:
            return ImageFont.truetype(path, size)
        except OSError:
            continue
    return ImageFont.load_default()


FONT = _load_font(13)


def checkerboard(h, w, cell=10):
    """透明底预览用的棋盘背景。"""
    yy, xx = np.mgrid[0:h, 0:w]
    light = np.array([233, 233, 233, 255], dtype=np.uint8)
    dark = np.array([205, 205, 205, 255], dtype=np.uint8)
    pick = ((yy // cell) + (xx // cell)) % 2
    bg = np.where(pick[:, :, None] == 0, light, dark).astype(np.uint8)
    return bg


def composite_over_checker(canvas: np.ndarray) -> Image.Image:
    bg = checkerboard(canvas.shape[0], canvas.shape[1])
    a = canvas[:, :, 3:4].astype(np.float32) / 255.0
    merged = (canvas[:, :, :3] * a + bg[:, :, :3] * (1 - a)).astype(np.uint8)
    return Image.fromarray(merged, "RGB")


def _dashed(draw, p0, p1, fill, width=1, dash=7, gap=5):
    x0, y0 = p0; x1, y1 = p1
    length = np.hypot(x1 - x0, y1 - y0)
    if length == 0:
        return
    ux, uy = (x1 - x0) / length, (y1 - y0) / length
    t = 0.0
    while t < length:
        t2 = min(t + dash, length)
        draw.line([(x0 + ux * t, y0 + uy * t),
                   (x0 + ux * t2, y0 + uy * t2)], fill=fill, width=width)
        t += dash + gap


def _seam_geometry(rep, cols, rows, th, tw):
    """返回接缝直线两端像素坐标与 flag 矩形坐标。"""
    if rep["kind"] == "v":
        r, c = rep["grid_line"]
        x = (c + 1) * tw
        line = ((x, r * th), (x, (r + 1) * th - 1))
        rects = [(x - 3, r * th + f["start"], x + 3,
                  r * th + f["end"] + 1) for f in rep["flags"]]
        limited = [(x, r * th + z["pos"]) for z in rep["limited"]]
    else:
        r, c = rep["grid_line"]
        y = (r + 1) * th
        line = ((c * tw, y), ((c + 1) * tw - 1, y))
        rects = [(c * tw + f["start"], y - 3,
                  c * tw + f["end"] + 1, y + 3) for f in rep["flags"]]
        limited = [(c * tw + z["pos"], y) for z in rep["limited"]]
    return line, rects, limited


def render_marked(canvas: np.ndarray, report: dict, cols: int, rows: int,
                  show_color=True, show_orientation=True,
                  show_limited=True, show_seams=True) -> Image.Image:
    base = composite_over_checker(canvas).convert("RGBA")
    overlay = Image.new("RGBA", base.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)
    th, tw = report["tile_size"]

    for rep in report["seams_v"] + report["seams_h"]:
        line, rects, limited = _seam_geometry(rep, cols, rows, th, tw)
        if show_seams:
            _dashed(draw, line[0], line[1], fill=SEAM_BASE, width=1)
        for f, rect in zip(rep["flags"], rects):
            if f["kind"] == "color" and not show_color:
                continue
            if f["kind"] == "orientation" and not show_orientation:
                continue
            color = COLOR_COLOR if f["kind"] == "color" else ORI_COLOR
            alpha = 235 if f["shape"] != "speckle" else 150
            draw.rectangle(rect, fill=color + (alpha,),
                           outline=(255, 255, 255, 220))
        if show_limited:
            for point in limited:
                x, y = point
                draw.ellipse((x - 3, y - 3, x + 3, y + 3),
                             outline=LIMITED_COLOR + (230,), width=2)

    out = Image.alpha_composite(base, overlay)
    out = _attach_legend(out)
    return out.convert("RGB")


def render_clean(canvas: np.ndarray) -> Image.Image:
    """不含任何标记的纯预览（透明处仍用棋盘底）。"""
    return composite_over_checker(canvas)


def _attach_legend(img: Image.Image) -> Image.Image:
    w = img.width
    items = [
        (COLOR_COLOR, "颜色跳变（长段/短段实心，毛点半透明）"),
        (ORI_COLOR, "纹理走向不连续"),
        (LIMITED_COLOR, "证据有限：透明格/较空块/平坦区"),
    ]
    # 先估算每项宽度，超宽则折成两行
    probe = ImageDraw.Draw(Image.new("RGBA", (4, 4)))
    item_w = [30 + int(probe.textlength(t, font=FONT)) + 34
              for _, t in items]
    one_line = 14 + sum(item_w)
    rows = [items] if one_line <= w else [items[:2], items[2:]]
    strip_h = LEGEND_H if len(rows) == 1 else LEGEND_H + 26
    strip = Image.new("RGBA", (w, strip_h), (255, 255, 255, 255))
    d = ImageDraw.Draw(strip)
    y_text = 22
    for row in rows:
        x = 14
        for color, text in row:
            d.rectangle((x, y_text - 3, x + 22, y_text + 17),
                        fill=color + (235,), outline=(90, 90, 90, 255))
            d.text((x + 30, y_text), text, fill=(40, 40, 40, 255),
                   font=FONT)
            x += 30 + int(d.textlength(text, font=FONT)) + 34
        y_text += 26
    merged = Image.new("RGBA", (w, img.height + strip_h),
                       (255, 255, 255, 255))
    merged.paste(img, (0, 0))
    merged.paste(strip, (0, img.height))
    return merged


def to_png_bytes(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()
