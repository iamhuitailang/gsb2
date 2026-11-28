"""成片/源片的像素级检测: 圆度、网格正方形、运动标记轨迹、四边色标。

全部基于 ffmpeg 解码出的真实 RGB 像素, 不依赖播放器或页面的显示效果。
颜色判定按"色相方向 + 亮度下限"做专用掩膜, 避免 H.264 压缩后相邻色标
(青 vs 蓝、黄 vs 品红)互相串色导致误检。
"""

from __future__ import annotations

import numpy as np

from .render import (
    BAR_BOTTOM,
    BAR_LEFT,
    BAR_RIGHT,
    BAR_THICK,
    BAR_TOP,
    CIRCLE,
    GRID,
    MARKER,
)


def _frame_rgb(frame: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    r = frame[..., 0].astype(np.int16)
    g = frame[..., 1].astype(np.int16)
    b = frame[..., 2].astype(np.int16)
    return r, g, b


def mask_circle(frame: np.ndarray) -> np.ndarray:
    """青色圆: G、B 均明显高于 R 且二者接近; 蓝色条 B>>G 被排除。

    阈值对 H.264 压缩变暗的细线放宽, 但保留 "G/B 接近" 这一色相硬约束。
    """
    r, g, b = _frame_rgb(frame)
    return (
        (g > 55)
        & (b > 60)
        & (g - r > 35)
        & (b - r > 35)
        & (np.abs(g - b) < 45)
    )


def mask_marker(frame: np.ndarray) -> np.ndarray:
    """红色运动标记: R 远高于 G、B。"""
    r, g, b = _frame_rgb(frame)
    return (r > 140) & (r - g > 70) & (r - b > 70)


def mask_grid(frame: np.ndarray) -> np.ndarray:
    """中性灰网格: 三通道接近且整体偏亮, 彩色元素全部被排除。"""
    r, g, b = _frame_rgb(frame)
    return (
        (r > 55)
        & (np.abs(r - g) < 22)
        & (np.abs(g - b) < 22)
        & (np.abs(r - b) < 22)
    )


def fit_circle(frame: np.ndarray) -> dict:
    """代数最小二乘拟合青色圆, 返回圆心、半径与圆度指标。"""
    mask = mask_circle(frame)
    ys, xs = np.nonzero(mask)
    if xs.size < 12:
        raise RuntimeError("未检测到足够的圆(青色)像素")

    # 圆方程 x^2+y^2 + Dx + Ey + F = 0 的最小二乘解。
    a = np.column_stack([xs, ys, np.ones_like(xs)]).astype(np.float64)
    b = -(xs.astype(np.float64) ** 2 + ys.astype(np.float64) ** 2)
    d, e, f = np.linalg.lstsq(a, b, rcond=None)[0]
    cx, cy = -d / 2.0, -e / 2.0
    radius = float(np.sqrt(max(0.0, (d * d + e * e) / 4.0 - f)))

    # 圆度的独立经验指标: 青色像素包围盒的高/宽比(正圆=1, 椭圆=SAR 反比)。
    bbox_w = float(np.ptp(xs))
    bbox_h = float(np.ptp(ys))
    bbox_ratio = bbox_h / bbox_w if bbox_w else float("nan")

    # 拟合残差(RMSE / 半径), 越小说明像素越贴近一个正圆。
    r_measured = np.sqrt((xs - cx) ** 2 + (ys - cy) ** 2)
    rmse = float(np.sqrt(np.mean((r_measured - radius) ** 2)))

    return {
        "center": (float(cx), float(cy)),
        "radius": radius,
        "rmse_ratio": rmse / radius if radius else float("nan"),
        "bbox_ratio": bbox_ratio,
        "bbox_size": (bbox_w, bbox_h),
        "n_pixels": int(xs.size),
    }


def _line_spacings(hits: np.ndarray) -> np.ndarray:
    """从布尔命中序列提取相邻网格线的中心间距。

    先把连续命中的多列/多行合并成一条线(线本身有 2~3px 宽), 再取相邻线中心
    的间距; 对漏线做一次容错: 若某间距约为基础间距的整数倍, 用基础间距替代,
    避免单条线漏检导致间距翻倍。
    """
    idx = np.nonzero(hits)[0]
    if idx.size < 3:
        return np.array([])
    # 连续段合并: 相邻命中位置差为 1 的归入同一条线, 记录每段中心。
    breaks = np.nonzero(np.diff(idx) > 1)[0]
    groups = np.split(idx, breaks + 1)
    centers = np.asarray([g.mean() for g in groups], dtype=np.float64)
    if centers.size < 3:
        return np.array([])
    diffs = np.diff(centers)
    base = float(np.median(diffs))
    fixed: list[float] = []
    for d in diffs:
        k = round(d / base) if base else 1
        if 2 <= k <= 4 and abs(d / k - base) / base < 0.18:
            fixed.extend([d / k] * k)  # 中间漏了 k-1 条线
        else:
            fixed.append(d)
    return np.asarray(fixed)


def grid_cell_ratio(frame: np.ndarray) -> dict:
    """检测灰网格线间距, 返回 纵向间距/横向间距(方格为 1)。"""
    mask = mask_grid(frame)
    h, w = mask.shape
    # 自适应阈值: 压缩后部分网格线变暗, 只要该列/行有超过四分之一的灰像素即算线。
    col_hits = mask.sum(axis=0) > 0.25 * h
    row_hits = mask.sum(axis=1) > 0.25 * w

    sx = _line_spacings(col_hits)
    sy = _line_spacings(row_hits)
    if sx.size == 0 or sy.size == 0:
        return {"found": False, "cell_ratio": None, "spacing_x": None, "spacing_y": None}
    px = float(np.median(sx))
    py = float(np.median(sy))
    return {
        "found": True,
        "cell_ratio": py / px if px else float("nan"),
        "spacing_x": px,
        "spacing_y": py,
    }


def marker_centroid(frame: np.ndarray) -> tuple[float, float] | None:
    """红色运动标记的质心(返回 None 表示该帧未检测到)。"""
    mask = mask_marker(frame)
    ys, xs = np.nonzero(mask)
    if xs.size < 6:
        return None
    return float(xs.mean()), float(ys.mean())


def _hue_score(rgb: np.ndarray, want: tuple[int, int, int]) -> np.ndarray:
    """每个像素对目标色相的符合度(越大越像); 基于通道相对关系, 对亮度漂移稳健。"""
    r = rgb[..., 0].astype(np.int16)
    g = rgb[..., 1].astype(np.int16)
    b = rgb[..., 2].astype(np.int16)
    if want == BAR_TOP:        # 绿
        return (g - r) + (g - b)
    if want == BAR_BOTTOM:     # 蓝
        return (b - r) + (b - g)
    if want == BAR_LEFT:       # 黄
        return (r - b) + (g - b)
    # 品红
    return (r - g) + (b - g)


def _hue_match_best(pixels: np.ndarray, want: tuple[int, int, int]) -> tuple[bool, tuple[int, int, int]]:
    """在边条区域内取色相符合度最高的像素, 模拟"这条边是否还存在目标色"。"""
    scores = _hue_score(pixels, want)
    best = int(np.argmax(scores))
    med = np.median(pixels, axis=0)
    rgb = tuple(int(v) for v in pixels[best])
    # 最强色相像素达标 且 中位色也不与目标色完全相反 => 色标存在(可能被压缩弱化)。
    strong_ok = scores[best] > 90
    return strong_ok, rgb, tuple(int(v) for v in med)


def edge_bars_present(frame: np.ndarray) -> dict:
    """检查四条边的色标是否还在(被裁剪则对应边颜色缺失)。"""
    h, w, _ = frame.shape
    t = max(BAR_THICK, 4)
    mid_lo, mid_hi = int(w * 0.25), int(w * 0.75)

    bands = {
        "top": (frame[:t, mid_lo:mid_hi].reshape(-1, 3), BAR_TOP),
        "bottom": (frame[h - t:, mid_lo:mid_hi].reshape(-1, 3), BAR_BOTTOM),
        "left": (frame[mid_lo:mid_hi, :t].reshape(-1, 3), BAR_LEFT),
        "right": (frame[mid_lo:mid_hi, w - t:].reshape(-1, 3), BAR_RIGHT),
    }
    result = {}
    for name, (pixels, want) in bands.items():
        present, best_rgb, med_rgb = _hue_match_best(pixels, want)
        result[name] = {
            "present": present,
            "best_rgb": best_rgb,
            "median_rgb": med_rgb,
            "want_rgb": want,
        }
    return result


def analyze_clip(frames: np.ndarray) -> dict:
    """对整段视频做完整检测, frames 形状 NxHxWx3。"""
    first, last = frames[0], frames[-1]
    circle_first = fit_circle(first)
    circle_last = fit_circle(last)
    grid = grid_cell_ratio(first)
    edges = edge_bars_present(first)

    trajectory = [marker_centroid(f) for f in frames]
    found = [p for p in trajectory if p is not None]

    return {
        "frame_size": (int(frames.shape[2]), int(frames.shape[1])),
        "n_frames": int(frames.shape[0]),
        "circle_first": circle_first,
        "circle_last": circle_last,
        "grid": grid,
        "edges": edges,
        "marker_trajectory": trajectory,
        "marker_found_count": len(found),
        "marker_first": found[0] if found else None,
        "marker_last": found[-1] if found else None,
    }
