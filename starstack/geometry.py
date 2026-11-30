"""几何工具: 半开矩形选区、Bresenham 直线光栅化。

坐标约定: 矩形一律用 ``(x0, y0, x1, y1)`` 表示, 原点在左上角,
x 向右、y 向下, 区间为半开 ``[x0, x1) x [y0, y1)``,
即包含 x0/y0, 不包含 x1/y1。
"""

from __future__ import annotations

import numpy as np


def normalize_rect(rect, shape):
    """把矩形裁剪到图像范围内; 裁剪后为空则返回 None。"""
    x0, y0, x1, y1 = (int(v) for v in rect)
    h, w = shape
    x0 = max(0, min(x0, w))
    x1 = max(0, min(x1, w))
    y0 = max(0, min(y0, h))
    y1 = max(0, min(y1, h))
    if x1 <= x0 or y1 <= y0:
        return None
    return (x0, y0, x1, y1)


def rasterize_rects(rects, shape):
    """把若干矩形栅格化为布尔遮罩 (True = 被排除的像素)。"""
    mask = np.zeros(shape, dtype=bool)
    for rect in rects or ():
        nr = normalize_rect(rect, shape)
        if nr is None:
            continue
        x0, y0, x1, y1 = nr
        mask[y0:y1, x0:x1] = True
    return mask


def rasterize_regions(regions, shape):
    """把混合区域列表栅格化为一张布尔遮罩。

    支持两种区域, 可混用:
    * 矩形: ``{"type": "rect", "xy": [x0, y0, x1, y1]}``(半开);
    * 像素集合: ``{"type": "pixels", "points": [[x, y], ...]}``,
      精确排除个别像素, 不波及同一区域内其它亮目标(星轨)。
    裸 4 元组/列表按矩形处理, 兼容旧数据。

    注意: 亮线在单通道画面里是覆盖性的(线压到星点时该帧该像素只剩线
    的亮度), 因此线像素一律排除, 由其它帧的次佳值补位——线与星点在
    同一帧恰好重合造成的小残差是单帧信息的物理上限, 由 verify 如实报告。
    """
    mask = np.zeros(shape, dtype=bool)
    h, w = shape
    for region in regions or ():
        if isinstance(region, dict) and region.get("type") == "pixels":
            for x, y in region.get("points", ()):
                x, y = int(x), int(y)
                if 0 <= x < w and 0 <= y < h:
                    mask[y, x] = True
        else:
            if isinstance(region, dict) and region.get("type") == "rect":
                rect = region["xy"]
            else:
                rect = region  # 裸 4 元组/列表按矩形处理, 兼容旧数据
            nr = normalize_rect(rect, shape)
            if nr is not None:
                x0, y0, x1, y1 = nr
                mask[y0:y1, x0:x1] = True
    return mask


def bresenham(p0, p1):
    """整数 Bresenham 直线, 返回像素坐标列表 ``[(x, y), ...]`` (含两端)。

    纯标准库实现, 给定端点时结果确定, 合成亮线和测试都用它。
    """
    x0, y0 = int(p0[0]), int(p0[1])
    x1, y1 = int(p1[0]), int(p1[1])
    dx = abs(x1 - x0)
    dy = -abs(y1 - y0)
    sx = 1 if x0 < x1 else -1
    sy = 1 if y0 < y1 else -1
    err = dx + dy
    points = []
    while True:
        points.append((x0, y0))
        if x0 == x1 and y0 == y1:
            break
        e2 = 2 * err
        if e2 >= dy:
            err += dy
            x0 += sx
        if e2 <= dx:
            err += dx
            y0 += sy
    return points


def rect_around_segment(p0, p1, pad=1):
    """根据线段两端点给出能包住整条线的半开矩形 (向外扩 pad 像素)。"""
    xs = [int(p0[0]), int(p1[0])]
    ys = [int(p0[1]), int(p1[1])]
    return (min(xs) - pad, min(ys) - pad, max(xs) + 1 + pad, max(ys) + 1 + pad)
