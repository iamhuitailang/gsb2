"""单帧缓慢底色(照度不均/shading)的拟合与去除。

同一张图里灰块上的灰度不是恒定的: 镜头暗角、照明渐晕会带来缓慢的空间变化。
如果直接对块内像素求标准差, 这部分确定性的底色变化会被算成噪声, 使亮部
噪声被系统性高估。做法是在每个采样框内拟合一个低阶多项式曲面(常数/平面/
二次曲面), 把拟合值当作底色扣除, 只对残差求离散度。多项式阶数低, 不会拟合
掉颗粒噪声本身(噪声在像素间快速变化, 曲面追不上)。
"""

from __future__ import annotations

import numpy as np


def design_matrix(shape: tuple[int, int], degree: int) -> np.ndarray:
    """构造归一化坐标上的多项式设计矩阵, 返回形状 (h*w, k)。

    坐标归一化到 [-1, 1], 避免 x^2 量级过大导致最小二乘条件数变差。
    """
    h, w = shape
    ys, xs = np.meshgrid(
        np.linspace(-1.0, 1.0, h),
        np.linspace(-1.0, 1.0, w),
        indexing="ij",
    )
    xs = xs.ravel()
    ys = ys.ravel()
    cols = [np.ones_like(xs)]
    if degree >= 1:
        cols += [xs, ys]
    if degree >= 2:
        cols += [xs * xs, xs * ys, ys * ys]
    if degree > 2:
        raise ValueError("shading 多项式阶数最多为 2")
    return np.column_stack(cols)


def detrend(block: np.ndarray, degree: int) -> tuple[np.ndarray, np.ndarray]:
    """返回 (拟合底色, 去底色残差), 形状与 block 相同。"""
    mat = design_matrix(block.shape, degree)
    coef, *_ = np.linalg.lstsq(mat, block.ravel().astype(np.float64), rcond=None)
    fitted = (mat @ coef).reshape(block.shape)
    return fitted, block.astype(np.float64) - fitted


def frame_patch_stats(block: np.ndarray, degree: int) -> dict:
    """单帧单块统计。

    mean:        块均值(亮度读数, 保留底色)
    spatial_std: 去底色后的块内残差标准差(空间噪声, 不含缓慢底色)
    raw_std:     未去底色的块内标准差(仅作对照, 不参与正式统计)
    shading_span:拟合底色在块内的极差, 量化该帧该块的底色变化幅度
    """
    values = block.astype(np.float64)
    fitted, resid = detrend(values, degree)
    return {
        "mean": float(values.mean()),
        "spatial_std": float(resid.std(ddof=1)),
        "raw_std": float(values.std(ddof=1)),
        "shading_span": float(fitted.max() - fitted.min()),
    }
