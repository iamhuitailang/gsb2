"""结果可视化与文件导出（需求 5）。"""

from __future__ import annotations

import json
import numpy as np
from PIL import Image, ImageDraw

from .compare import CompareResult
from .geometry import Axis
from .imaging import reflect_image, image_center


def checkerboard(h: int, w: int, block: int = 12,                 c1=(238, 238, 238), c2=(205, 205, 205)) -> np.ndarray:
    """透明区域用棋盘格垫底，避免“透明=对称”的视觉误判。"""
    yy, xx = np.mgrid[0:h, 0:w]
    mask = ((xx // block) + (yy // block)) % 2 == 0
    bg = np.empty((h, w, 3), dtype=np.uint8)
    bg[mask] = c1
    bg[~mask] = c2
    return bg


def composite_over(rgba: np.ndarray, bg: np.ndarray | None = None) -> np.ndarray:
    h, w = rgba.shape[:2]
    if bg is None:
        bg = checkerboard(h, w)
    a = rgba[..., 3:4].astype(np.float64) / 255.0
    out = rgba[..., :3].astype(np.float64) * a + bg.astype(np.float64) * (1 - a)
    return out.astype(np.uint8)


def draw_axis_line(rgb: np.ndarray, axis: Axis,
                   center: np.ndarray, color=(255, 60, 60),
                   width: int = 2) -> np.ndarray:
    """在 RGB 图上画贯穿全图的轴线。"""
    im = Image.fromarray(rgb, mode="RGB")
    d = ImageDraw.Draw(im)
    h, w = rgb.shape[:2]
    u = axis.direction()
    p0 = axis.point_on(center)
    big = float(np.hypot(w, h)) * 1.2
    p1 = p0 - u * big
    p2 = p0 + u * big
    d.line((p1[0], p1[1], p2[0], p2[1]), fill=color, width=width)
    return np.asarray(im)


def overlay_image(img: np.ndarray, axis: Axis,
                  center: np.ndarray | None = None,
                  alpha: float = 0.45) -> np.ndarray:
    """原图与镜像半透明叠加（棋盘垫底），并画出轴线。"""
    if center is None:
        center = image_center(img)
    mir = reflect_image(img, axis, center)
    h, w = img.shape[:2]
    bg = checkerboard(h, w).astype(np.float64)
    a1 = img[..., 3:4] / 255.0
    a2 = mir[..., 3:4] / 255.0
    c1 = img[..., :3].astype(np.float64)
    c2 = mir[..., :3].astype(np.float64)
    # 两层先各自叠在棋盘上，再等权混合
    base1 = c1 * a1 + bg * (1 - a1)
    base2 = c2 * a2 + bg * (1 - a2)
    mix = base1 * (1 - alpha) + base2 * alpha
    out = draw_axis_line(mix.astype(np.uint8), axis, center)
    return out


def difference_image(result: CompareResult,
                     center: np.ndarray) -> np.ndarray:
    """带轴线的彩色差异图。"""
    return draw_axis_line(result.diff_vis, result.axis, center)


def fold_panels(img: np.ndarray, axis: Axis,
                center: np.ndarray | None = None) -> np.ndarray:
    """对折拼接：左板=原图，右板=把 -n 侧折到 +n 侧的同框结果。

    右板同时保留原 +n 侧（不透明）与折过来的 -n 侧（半透明红调），
    缺口/透明处在棋盘上直接可见。
    """
    if center is None:
        center = image_center(img)
    h, w = img.shape[:2]
    mir = reflect_image(img, axis, center)
    n = axis.normal()
    p0 = axis.point_on(center)
    yy, xx = np.mgrid[0:h, 0:w]
    pos_side = ((xx - p0[0]) * n[0] + (yy - p0[1]) * n[1]) > 0
    neg_side = ~pos_side

    bg = checkerboard(h, w).astype(np.float64)
    # 右板：先放 +n 侧原图
    keep = (img[..., 3] > 16)[..., None] & pos_side[..., None]
    panel = np.where(keep, img[..., :3].astype(np.float64), bg)
    # 再叠折过来的 -n 侧（镜像图里取源坐标 -n 侧的部分）
    folded = (mir[..., 3] > 16)[..., None] & neg_side[..., None]
    tint = mir[..., :3].astype(np.float64) * 0.55 + np.array(
        [255, 90, 90]) * 0.45
    panel = np.where(folded, tint * 0.55 + panel * 0.45, panel)
    panel = draw_axis_line(panel.astype(np.uint8), axis, center)

    left = composite_over(img)
    gap = np.full((h, 10, 3), 255, dtype=np.uint8)
    return np.concatenate([left, gap, panel], axis=1)


def save_report(img: np.ndarray, result: CompareResult,
                out_prefix: str, center: np.ndarray | None = None,
                extra: dict | None = None) -> dict[str, str]:
    """导出叠加图、差异图、对折图和 JSON 指标，返回文件路径表。"""
    if center is None:
        center = image_center(img)
    paths = {
        "overlay": out_prefix + "_overlay.png",
        "difference": out_prefix + "_difference.png",
        "fold": out_prefix + "_fold.png",
        "metrics": out_prefix + "_metrics.json",
    }
    Image.fromarray(overlay_image(img, result.axis, center)).save(paths["overlay"])
    Image.fromarray(difference_image(result, center)).save(paths["difference"])
    Image.fromarray(fold_panels(img, result.axis, center)).save(paths["fold"])
    payload = result.metrics()
    if extra:
        payload.update(extra)
    with open(paths["metrics"], "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    return paths
