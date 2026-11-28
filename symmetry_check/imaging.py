"""读图与沿轴反射重采样。"""

from __future__ import annotations

import numpy as np
from PIL import Image

from .geometry import Axis


def load_rgba(path: str) -> np.ndarray:
    """读成 RGBA uint8 数组；无 alpha 通道时按完全不透明处理。"""
    im = Image.open(path)
    if im.mode != "RGBA":
        im = im.convert("RGBA")
    return np.asarray(im)


def image_center(img: np.ndarray) -> np.ndarray:
    h, w = img.shape[:2]
    return np.array([(w - 1) / 2.0, (h - 1) / 2.0])


def downscale_rgba(img: np.ndarray, max_side: int) -> np.ndarray:
    """带 alpha 预乘的等比缩小，避免半透明边缘出现暗边/亮边。"""
    h, w = img.shape[:2]
    scale = min(1.0, max_side / max(h, w))
    if scale >= 1.0:
        return img
    nw, nh = max(1, round(w * scale)), max(1, round(h * scale))
    im = Image.fromarray(img, mode="RGBA")
    premul = im.convert("RGBa")  # 预乘 alpha
    small = premul.resize((nw, nh), Image.LANCZOS)
    return np.asarray(small.convert("RGBA"))


def alpha_mask(img: np.ndarray, alpha_thresh: int = 16) -> np.ndarray:
    """有效（非透明）像素掩膜。"""
    return img[..., 3] > alpha_thresh


def reflect_image(img: np.ndarray, axis: Axis,
                  center: np.ndarray | None = None) -> np.ndarray:
    """把整幅图沿 axis 镜像，返回同尺寸 RGBA 数组。

    使用 PIL 的仿射变换（输出坐标 -> 输入坐标），采样不到的位置
    保持透明；RGB 与 alpha 一起重采样，避免边缘假色。
    """
    h, w = img.shape[:2]
    if center is None:
        center = image_center(img)
    p0 = axis.point_on(center)
    r = axis.reflection_matrix()
    # 输出坐标 q 对应的输入坐标：p = R (q - p0) + p0 = R q + (p0 - R p0)
    b = p0 - r @ p0
    # PIL 约定 (a,b,c,d,e,f)：in_x = a*x + b*y + c（注意其参数名与本变量冲突，
    # 这里按 PIL 文档的六元组顺序组织）
    coeffs = (r[0, 0], r[0, 1], b[0],
              r[1, 0], r[1, 1], b[1])
    src = Image.fromarray(img, mode="RGBA")
    mirrored = src.transform(
        (w, h), Image.AFFINE, coeffs,
        resample=Image.BILINEAR, fillcolor=(0, 0, 0, 0),
    )
    return np.asarray(mirrored)
