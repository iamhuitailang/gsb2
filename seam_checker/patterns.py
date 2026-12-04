"""内置测试纹样：正确斜线、折向斜线、细点、交错条纹。

所有斜纹/条纹都用线性整数相位（x+y、x-y 等）并让周期整除瓦片尺寸，
保证瓦片左右、上下边界严格同相，平铺后像素级连续。
生成器返回 HxWx4 的 uint8 RGBA 数组，尺寸默认 96x96。
"""
from __future__ import annotations

import numpy as np

from .geometry import as_array

BG = (245, 242, 235)
INK = (52, 88, 148)
INK2 = (176, 86, 86)
PERIOD = 16      # 整除 96，斜纹沿 x/y 的周期严格包裹
HALF = 2.2       # 软条纹半宽，抗锯齿让结构张量方向稳定


def _canvas(size: int, transparent: bool):
    arr = np.zeros((size, size, 4), dtype=np.uint8)
    if not transparent:
        arr[:, :, :3] = BG
        arr[:, :, 3] = 255
    return arr


def _soft_band(phase: np.ndarray, period: int = PERIOD,
               half: float = HALF) -> np.ndarray:
    """线性相位上的软条纹遮罩，周期严格等于 period 个像素。"""
    d = np.abs((phase + period / 2) % period - period / 2)
    return np.clip(half - d, 0.0, 1.0)


def _paint(arr: np.ndarray, m: np.ndarray, ink=INK, transparent: bool = False):
    bg = np.array(BG, dtype=np.float32)
    fg = np.array(ink, dtype=np.float32)
    for k in range(3):
        arr[:, :, k] = np.where(arr[:, :, 3] > 0,
                                bg[k] * (1 - m) + fg[k] * m, fg[k] * m)
    if transparent:
        arr[:, :, 3] = np.round(m * 255).astype(np.uint8)
    return arr.astype(np.uint8)


def diagonal(size: int = 96, *, transparent: bool = False,
             ink=INK) -> np.ndarray:
    """正确平铺的 45° 斜条纹（\\\\ 方向），接缝处像素级连续。"""
    arr = _canvas(size, transparent)
    yy, xx = np.mgrid[0:size, 0:size]
    # x+y 为常数的直线即 45° 斜纹；period 整除 size => 边界同相
    m = _soft_band((xx + yy).astype(np.float32))
    return _paint(arr, m, ink, transparent)


def folded_diagonal(size: int = 96, *, transparent: bool = False) -> np.ndarray:
    """斜线颜色相同、但跨接缝折向相反的瓦片。

    连续 V 形（chevron）软条纹：折点在 x=size/2，相位关于折点对称，
    折点与瓦片左右边界都落在同相位置。平铺后竖直接缝两侧斜道斜率
    相反（\\\\ 接 /），颜色完全连续——只暴露走向不连续。
    """
    arr = _canvas(size, transparent)
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    d_x = np.abs(xx - size / 2)
    # 折点处相位连续；|x-size/2| 与 y 都在边界同相（period 整除 size/2）
    m = _soft_band(yy - d_x)
    return _paint(arr, m, INK, transparent)


def dots(size: int = 96, *, transparent: bool = True,
         noisy_edges: bool = False, seed: int = 7) -> np.ndarray:
    """周期细点（间距整除尺寸，无缝）。noisy_edges 时左边界撒一个毛点。"""
    rng = np.random.default_rng(seed)
    arr = _canvas(size, transparent)
    yy, xx = np.mgrid[0:size, 0:size]
    spacing = 16
    r = 3.0
    dist = np.sqrt(((xx + spacing / 2) % spacing - spacing / 2) ** 2
                   + ((yy + spacing / 2) % spacing - spacing / 2) ** 2)
    m = np.clip(r - dist, 0, 1).astype(np.float32)
    arr = _paint(arr, m, INK, transparent)
    if noisy_edges:
        # 单个毛点：只落在左边界，对边没有对应像素 -> 接缝处孤立跳变
        py = int(rng.integers(12, size - 12))
        arr[py, 0, :3] = INK2
        arr[py, 0, 3] = 255
    return arr


def interlace(size: int = 96, *, transparent: bool = False) -> np.ndarray:
    """交错条纹：水平软色带，沿 x 做周期性明暗交错的编织纹。

    相位只依赖 y（周期整除尺寸），沿 x 完全不变，因此条纹走向在所有
    接缝处恒定连续；用来验证走向检查不会把正常水平条纹误判成折线。
    """
    arr = _canvas(size, transparent)
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    # 主色带由 y 决定；叠一个同周期的 x 向轻微交错，形成编织肌理
    weave = 0.35 * np.sin(2 * np.pi * xx / PERIOD)
    phase = yy + weave
    d = np.abs((phase + PERIOD / 2) % PERIOD - PERIOD / 2)
    m = np.clip(HALF - d, 0.0, 1.0)
    return _paint(arr, m, INK, transparent)


BUILTINS = {
    "diagonal": ("正确斜线（无缝对照）", diagonal),
    "folded": ("折向斜线（接缝折线）", folded_diagonal),
    "dots": ("细点（透明底）", dots),
    "interlace": ("交错条纹", interlace),
}


def load_png(path: str) -> np.ndarray:
    from PIL import Image
    with Image.open(path) as im:
        return as_array(im.convert("RGBA"))
