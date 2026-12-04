"""瓦片几何：旋转/镜像、原图坐标逆映射、平铺合成与周期换起点。

约定 transform 参数：
  r 取 0..3，np.rot90 的次数（逆时针 90° * r）；
  flip_h 为水平镜像（左右翻转），先镜像后旋转。
"""
from __future__ import annotations

import numpy as np
from PIL import Image

# 合法变换组合，(rot90 次数, 水平镜像)
TRANSFORMS = [(r, fh) for r in range(4) for fh in (False, True)]


def as_array(img) -> np.ndarray:
    """PIL 图像或 ndarray 统一转为 HxWx4 的 uint8 RGBA 数组。"""
    if isinstance(img, np.ndarray):
        arr = img
    else:
        arr = np.asarray(img)
    if arr.dtype != np.uint8:
        arr = np.clip(arr, 0, 255).astype(np.uint8)
    if arr.ndim == 2:
        arr = np.stack([arr] * 3 + [np.full_like(arr, 255)], axis=-1)
    elif arr.shape[2] == 3:
        alpha = np.full(arr.shape[:2], 255, dtype=np.uint8)
        arr = np.concatenate([arr, alpha[:, :, None]], axis=-1)
    elif arr.shape[2] == 4:
        pass
    else:
        raise ValueError(f"无法识别的图像通道数: {arr.shape}")
    return np.ascontiguousarray(arr)


def transform(arr: np.ndarray, r: int, flip_h: bool) -> np.ndarray:
    """对瓦片做镜像 + 旋转。"""
    out = arr
    if flip_h:
        out = out[:, ::-1, :]
    if r:
        out = np.rot90(out, k=r)
    return np.ascontiguousarray(out)


def inverse_point(y: int, x: int, r: int, flip_h: bool,
                  h: int, w: int):
    """把变换后瓦片内的 (y, x) 映回原图坐标。

    h, w 为原图高宽。非方形瓦片只允许 r in (0, 2)，否则尺寸对不上。
    """
    # 先撤销旋转
    if r == 0:
        oy, ox = y, x
    elif r == 1:  # 变换后高=w 宽=h；逆映射 (y,x)->(x, h-1-y)
        oy, ox = x, h - 1 - y
    elif r == 2:
        oy, ox = h - 1 - y, w - 1 - x
    else:  # r == 3
        oy, ox = w - 1 - x, y
    # 再撤销水平镜像
    if flip_h:
        ox = w - 1 - ox
    return oy, ox


def roll_tile(arr: np.ndarray, shift_y: int, shift_x: int) -> np.ndarray:
    """单瓦周期换起点（等价于整幅平铺平移，接缝位置不变、内容轮转）。"""
    if shift_y % arr.shape[0] or shift_x % arr.shape[1]:
        arr = np.roll(arr, shift=(shift_y, shift_x), axis=(0, 1))
    return np.ascontiguousarray(arr)


def compose_grid(tiles, cols: int, rows: int) -> np.ndarray:
    """把逐块瓦片（每块 HxWx4）拼成 rows x cols 的大图。

    tiles 长度需等于 cols*rows，按行优先排列。
    """
    th, tw = tiles[0].shape[:2]
    canvas = np.zeros((rows * th, cols * tw, 4), dtype=np.uint8)
    for idx, tile in enumerate(tiles):
        r, c = divmod(idx, cols)
        canvas[r * th:(r + 1) * th, c * tw:(c + 1) * tw, :] = tile
    return canvas


def cell_occupancy(tile: np.ndarray, alpha_limit: int = 16) -> float:
    """瓦片内不透明像素占比，用于判断“较空的块”。"""
    alpha = tile[:, :, 3].astype(np.uint16)
    return float(np.count_nonzero(alpha > alpha_limit) / alpha.size)


def image_from_array(arr: np.ndarray) -> Image.Image:
    return Image.fromarray(arr, mode="RGBA")
