"""生成固定的 CMYK 四通道测试样例。

画布 320x200, 各区域位置固定, 并在 ANCHORS 中登记锚点坐标,
测试与导出 CSV 都基于这些锚点读处理前后的通道值。

区域一览:
- 顶部渐变带: 总量约 110 -> 310, 同时覆盖达标、恰好 300、超额三种像素
- 大片深块 A: (100, 95, 95, 80) 总量 370, 默认上限 300 下超额
- 纯黑小字块: 底色 (90,70,70,50)=280, 黑字 K=100 处总量 330 (超额)
- 四路 70 块: (70,70,70,70) 总量 280
- 空白块: 四层全 0
- 色域边缘条: 单层 100 (C / M / Y / K)
- 边界块: 两组总量恰好 300 的色块, 验证"等于上限不算超额"
- 深块 B: (90,85,85,80) 总量 340, 未保护区的第二处超额
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from PIL import Image, ImageDraw, ImageFont

WIDTH, HEIGHT = 320, 200

# 区域矩形 (x0, y0, x1, y1), 开区间
REGIONS = {
    "gradient":  (0, 0, 240, 40),
    "dark370":   (0, 40, 120, 110),
    "text":      (120, 40, 240, 110),
    "block280":  (0, 110, 120, 150),
    "blank":     (120, 110, 240, 150),
    "edge_c":    (240, 0, 320, 40),
    "edge_m":    (240, 40, 320, 80),
    "edge_y":    (240, 80, 320, 110),
    "boundary_cmyk": (240, 110, 320, 145),
    "boundary_cmy":  (240, 145, 320, 180),
    "edge_k":    (240, 180, 320, 200),
    "soft120":   (0, 150, 120, 200),
    "dark340":   (120, 150, 240, 200),
}

# 固定锚点: 名称 -> (x, y)
ANCHORS = {
    "渐变_低墨端": (10, 20),
    "渐变_高墨端": (225, 20),
    "大片深块370": (60, 75),
    "小字块底色": (130, 48),
    "四路70总量280": (60, 130),
    "空白块": (180, 130),
    "色域边缘_C": (280, 20),
    "色域边缘_M": (280, 60),
    "色域边缘_Y": (280, 95),
    "色域边缘_K": (280, 190),
    "边界_恰好300_CMYK": (280, 125),
    "边界_恰好300_CMY": (280, 162),
    "深块340": (180, 175),
    "浅块120": (60, 175),
}


def _load_font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for path in (
        "/System/Library/Fonts/Supplemental/Arial.ttf",
        "/System/Library/Fonts/Helvetica.ttc",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/Library/Fonts/Arial.ttf",
    ):
        try:
            return ImageFont.truetype(path, size)
        except OSError:
            continue
    return ImageFont.load_default()


@dataclass
class Sample:
    plates: np.ndarray           # (4, H, W), 0~100
    text_mask: np.ndarray        # bool (H, W), 纯黑小字字形
    text_region: tuple           # 小字块矩形
    anchors: dict
    regions: dict


def build_sample() -> Sample:
    plates = np.zeros((4, HEIGHT, WIDTH), dtype=np.float64)
    c, m, y, k = plates

    def fill(rect, values):
        x0, y0, x1, y1 = rect
        for ch, value in enumerate(values):
            plates[ch, y0:y1, x0:x1] = value

    # 渐变带: C 横向 0->100, M 纵向 0->100, Y=50, K=60 => 总量 110..310
    x0, y0, x1, y1 = REGIONS["gradient"]
    xs = np.linspace(0.0, 100.0, x1 - x0)[None, :]
    ys = np.linspace(0.0, 100.0, y1 - y0)[:, None]
    c[y0:y1, x0:x1] = np.tile(xs, (y1 - y0, 1))
    m[y0:y1, x0:x1] = np.tile(ys, (1, x1 - x0))
    y[y0:y1, x0:x1] = 50.0
    k[y0:y1, x0:x1] = 60.0

    fill(REGIONS["dark370"], (100, 95, 95, 80))     # 总量 370
    fill(REGIONS["text"], (90, 70, 70, 50))         # 底色总量 280
    fill(REGIONS["block280"], (70, 70, 70, 70))     # 总量 280
    fill(REGIONS["soft120"], (40, 30, 30, 20))      # 总量 120
    fill(REGIONS["dark340"], (90, 85, 85, 80))      # 总量 340

    # 色域边缘: 各单层 100
    fill(REGIONS["edge_c"], (100, 0, 0, 0))
    fill(REGIONS["edge_m"], (0, 100, 0, 0))
    fill(REGIONS["edge_y"], (0, 0, 100, 0))
    fill(REGIONS["edge_k"], (0, 0, 0, 100))

    # 边界块: 总量恰好 300, 严格等于上限, 不应被判超额
    fill(REGIONS["boundary_cmyk"], (75, 75, 75, 75))
    fill(REGIONS["boundary_cmy"], (100, 100, 100, 0))

    # 纯黑小字: 字形位置 K 拉到 100 (其余通道保持底色), 字形总量 330
    text_mask = np.zeros((HEIGHT, WIDTH), dtype=bool)
    tx0, ty0, tx1, ty1 = REGIONS["text"]
    font = _load_font(22)
    glyph = Image.new("L", (tx1 - tx0, ty1 - ty0), 0)
    draw = ImageDraw.Draw(glyph)
    draw.text((6, 18), "INK 小字", font=font, fill=255, anchor="lm")
    glyph_arr = np.asarray(glyph) > 128
    text_mask[ty0:ty1, tx0:tx1] = glyph_arr
    k[text_mask] = 100.0

    return Sample(
        plates=plates,
        text_mask=text_mask,
        text_region=REGIONS["text"],
        anchors=dict(ANCHORS),
        regions=dict(REGIONS),
    )
