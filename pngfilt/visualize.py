"""生成按行查看的诊断图：左为还原图像，右为逐行滤波器色带，底部图例。

色板取 dataviz 参考调色板分类色前 5 槽，已通过色盲安全校验；
其中 aqua/yellow/magenta 对浅底面对比度不足 3:1，按 relief 规则补偿：
色带旁始终有「编号+名称」图例，行足够高时色带内直接画编号，
另有 CSV 表视图（analyze.export_csv）承载同一信息。
"""

from __future__ import annotations

from PIL import Image, ImageDraw, ImageFont

from .filters import FILTER_NAMES
from .png_io import PngImage
from .analyze import reconstruct

# filter code -> 校验过的分类色（蓝/橙/青/黄/品红）
FILTER_COLORS = {
    0: "#2a78d6",
    1: "#eb6834",
    2: "#1baf7a",
    3: "#eda100",
    4: "#e87ba4",
}
SURFACE = "#fcfcfb"
INK = "#0b0b0b"
MUTED = "#52514e"
# 黄底用深字，其余用白字（参考调色板 label-inside 规则）
_LABEL_INK = {0: "#ffffff", 1: "#ffffff", 2: "#ffffff", 3: "#0b0b0b", 4: "#ffffff"}


def _load_font(size: int):
    # 优先带 CJK 字形的系统字体，避免中文渲染成方框；最后才回退位图默认字体
    for path in (
        "/System/Library/Fonts/PingFang.ttc",
        "/System/Library/Fonts/STHeiti Light.ttc",
        "/System/Library/Fonts/Supplemental/Songti.ttc",
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/System/Library/Fonts/Supplemental/Arial.ttf",
    ):
        try:
            return ImageFont.truetype(path, size)
        except OSError:
            continue
    return ImageFont.load_default()


def _source_image(img: PngImage, rows: list[bytearray]) -> Image.Image:
    mode = "L" if img.channels == 1 else "RGB"
    flat = b"".join(bytes(r) for r in rows)
    return Image.frombytes(mode, (img.width, img.height), flat).convert("RGB")


def render_row_view(img: PngImage, out_path: str) -> str:
    """渲染逐行诊断图并写盘，返回路径。"""
    rows = reconstruct(img)
    choices = img.filter_types()
    counts: dict[int, int] = {}
    for c in choices:
        counts[c] = counts.get(c, 0) + 1

    # 放大倍数：让每一行高一点便于对齐查看，同时限制整图宽度
    scale = max(1, min(12, 320 // max(img.height, 1)))
    while img.width * scale > 760 and scale > 1:
        scale -= 1
    gap = 2 if scale >= 4 else 0  # 行间 2px 表面色间隔（太小的图不加，否则色带被吃掉）

    src = _source_image(img, rows).resize(
        (img.width * scale, img.height * scale), Image.Resampling.NEAREST
    )
    band_w = 40
    margin = 14
    top = 64          # 标题区
    legend_h = 78     # 图例可能折成两行，预留两行高度
    row_label_w = 46

    canvas_w = margin + row_label_w + src.width + 16 + band_w + margin
    canvas_h = top + src.height + legend_h
    canvas = Image.new("RGB", (canvas_w, canvas_h), SURFACE)
    draw = ImageDraw.Draw(canvas)
    font_title = _load_font(16)
    font = _load_font(12)
    font_small = _load_font(10)

    # 标题区
    kind = "8 位灰度" if img.channels == 1 else "8 位 RGB"
    draw.text((margin, 10), "PNG 逐行滤波器诊断图", fill=INK, font=font_title)
    draw.text(
        (margin, 32),
        f"{img.source}  ·  {img.width}×{img.height}  ·  {kind}  ·  "
        f"放大 {scale}×  ·  色带每行与左侧图像行一一对应",
        fill=MUTED,
        font=font_small,
    )

    x_img = margin + row_label_w
    y0 = top
    canvas.paste(src, (x_img, y0))
    draw.rectangle(
        [x_img - 1, y0 - 1, x_img + src.width, y0 + src.height],
        outline="#c3c2b7",
    )

    # 左侧行号刻度：最多约 20 个
    step = max(1, img.height // 20)
    for y in range(0, img.height, step):
        cy = y0 + y * scale
        draw.line([(x_img - 5, cy), (x_img - 1, cy)], fill=MUTED)
        draw.text((margin, cy - 6), str(y), fill=MUTED, font=font_small)

    # 右侧滤波器色带（逐行对齐）
    x_band = x_img + src.width + 16
    for y, code in enumerate(choices):
        top_y = y0 + y * scale
        draw.rectangle(
            [x_band, top_y, x_band + band_w - 1, top_y + scale - 1 - gap],
            fill=FILTER_COLORS[code],
        )
        if scale >= 12:  # 行够高才在色带内直接画编号
            draw.text(
                (x_band + band_w // 2 - 3, top_y + scale // 2 - 7),
                str(code),
                fill=_LABEL_INK[code],
                font=font,
            )
    draw.rectangle(
        [x_band - 1, y0 - 1, x_band + band_w, y0 + src.height],
        outline="#c3c2b7",
    )
    draw.text((x_band - 2, y0 - 16), "每行 filter", fill=MUTED, font=font_small)

    # 底部图例：编号 + 名称 + 本图实际行数；按可用宽度自动折行，避免右侧裁切
    lx = margin
    ly = y0 + src.height + 16
    line_h = 24
    max_x = canvas_w - margin
    for code in range(5):
        swatch = 14
        label = f"{code} {FILTER_NAMES[code]}（{counts.get(code, 0)} 行）"
        item_w = swatch + 8 + int(draw.textlength(label, font=font))
        if lx + item_w > max_x:
            lx = margin
            ly += line_h
        draw.rectangle([lx, ly, lx + swatch, ly + swatch], fill=FILTER_COLORS[code])
        draw.text((lx + swatch + 5, ly - 1), label, fill=INK, font=font)
        lx += item_w + 18

    canvas.save(out_path)
    return out_path
