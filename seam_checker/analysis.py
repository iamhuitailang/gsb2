"""接缝分析：颜色跳变、纹理走向不连续、可疑切边与角点对照。

关键实现：结构张量在**整张拼接图**上只计算一次，接缝两侧的窗口因此能
跨边界取到真实 Sobel 梯度，避免逐块计算时瓦片边缘梯度为零造成的误报。

两类问题分开输出：
  color       接缝两侧 RGB 距离超阈（含一侧透明造成的硬边）
  orientation 接缝两侧结构张量主方向夹角超阈（斜道接成折线在这里暴露）
每个问题按沿缝长度分为 speckle（单个毛点）/ short / long（长段走向偏离）。
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .geometry import inverse_point

R_ALONG = 3   # 沿缝方向窗口半径
R_ACROSS = 2  # 跨缝方向窗口半径：每侧至少含一个完整软条纹梯度


# ---------------------------------------------------------------- 基础工具

def _integral(a: np.ndarray) -> np.ndarray:
    pad = np.zeros((a.shape[0] + 1, a.shape[1] + 1), dtype=np.float64)
    pad[1:, 1:] = np.cumsum(np.cumsum(a.astype(np.float64), 0), 1)
    return pad


def _win(ii, y0, x0, y1, x1) -> float:
    y0 = max(y0, 0); x0 = max(x0, 0)
    y1 = min(y1, ii.shape[0] - 2); x1 = min(x1, ii.shape[1] - 2)
    if y1 < y0 or x1 < x0:
        return 0.0
    return float(ii[y1 + 1, x1 + 1] - ii[y0, x1 + 1]
                 - ii[y1 + 1, x0] + ii[y0, x0])


@dataclass
class TensorField:
    rgb: np.ndarray
    alpha: np.ndarray
    ixx: np.ndarray
    iyy: np.ndarray
    ixy: np.ndarray
    edge_energy: float

    @classmethod
    def build(cls, img: np.ndarray) -> "TensorField":
        rgb = img[:, :, :3].astype(np.float64)
        alpha = img[:, :, 3].astype(np.float64)
        lum = (0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1]
               + 0.114 * rgb[:, :, 2])
        gx = np.zeros_like(lum)
        gy = np.zeros_like(lum)
        gx[:, 1:-1] = lum[:, 2:] - lum[:, :-2]
        gy[1:-1, :] = lum[2:, :] - lum[:-2, :]
        w = alpha / 255.0
        ixx = _integral(gx * gx * w)
        iyy = _integral(gy * gy * w)
        ixy = _integral(gx * gy * w)
        edge = np.concatenate([gx[:, :2].ravel(), gx[:, -2:].ravel(),
                               gy[:2, :].ravel(), gy[-2:, :].ravel()])
        edge_e = float(np.percentile(np.abs(edge), 95)) ** 2
        return cls(rgb, alpha, ixx, iyy, ixy, max(edge_e, 1.0))

    def window(self, y0, x0, y1, x1):
        return (_win(self.ixx, y0, x0, y1, x1),
                _win(self.iyy, y0, x0, y1, x1),
                _win(self.ixy, y0, x0, y1, x1))


def _dominant(jxx, jyy, jxy):
    """主梯度方向（模 pi 等价）、能量、各向异性置信度 0..1。"""
    energy = jxx + jyy
    conf = np.hypot(jxx - jyy, 2 * jxy) / (energy + 1e-9)
    ang = 0.5 * np.arctan2(2 * jxy, jxx - jyy)
    return ang, energy, min(float(conf), 1.0)


def _angle_diff(a, b):
    d = (a - b + np.pi / 2) % np.pi - np.pi / 2
    return abs(float(d))


def _group_runs(positions, values, long_min, gap_tol=2):
    runs = []
    if len(positions) == 0:
        return runs
    start = prev = int(positions[0])
    vals = [float(values[0])]
    for p, v in zip(positions[1:], values[1:]):
        p = int(p)
        if p - prev <= gap_tol:
            vals.append(float(v))
        else:
            runs.append((start, prev, vals))
            start = p
            vals = [float(v)]
        prev = p
    runs.append((start, prev, vals))
    out = []
    for s, e, vs in runs:
        n = e - s + 1
        shape = "speckle" if n == 1 else ("long" if n >= long_min else "short")
        out.append({"start": s, "end": e, "length": n, "shape": shape,
                    "peak": round(float(max(vs)), 2),
                    "mean": round(float(np.mean(vs)), 2)})
    return out


# ---------------------------------------------------------------- 单条接缝

def _interior_color_baseline(field: TensorField, y0: int, y1: int,
                             x_ref: int) -> float:
    """瓦片内部相邻像素色差的高分位值，作为“正常纹理步长”基线。

    取接缝两侧各两列内部邻对（不跨任何接缝），用 90 分位刻画纹理自身
    的最强正常过渡；接缝色差只有显著超过它才算离群硬跳变。
    """
    rows = np.arange(y0, y1)
    pairs = [
        (field.rgb[rows, x_ref - 2], field.rgb[rows, x_ref - 1]),
        (field.rgb[rows, x_ref + 1], field.rgb[rows, x_ref + 2]),
    ]
    diffs = np.concatenate([np.linalg.norm(a - b, axis=1) for a, b in pairs])
    return float(np.percentile(diffs, 90)) if diffs.size else 0.0


def _scan_vertical_global(field: TensorField, seam_col: int, y0: int, y1: int,
                          *, color_limit, angle_limit, alpha_limit,
                          long_min, margin):
    """在整张画布上扫描竖直接缝（seam_col 是右块首列）。

    颜色：超绝对阈值，且显著超过瓦片内部正常纹理步长（90 分位基线）。
    走向：跨缝结构张量主方向夹角超阈，并用能量/各向异性门控剔除平坦区。
    """
    color_pos, color_val, ori_pos, ori_val, limited = [], [], [], [], []
    angle_lim = np.deg2rad(angle_limit)
    e_min = 0.02 * field.edge_energy
    h = y1 - y0
    base = _interior_color_baseline(field, y0, y1, seam_col - 1)
    color_floor = max(color_limit, 1.6 * base + 10)

    for y in range(y0, y1):
        ly = y - y0
        ya, yb = y - R_ALONG, y + R_ALONG
        ja = field.window(ya, seam_col - 1 - R_ACROSS, yb, seam_col - 1)
        jb = field.window(ya, seam_col, yb, seam_col + R_ACROSS)
        aa_px = float(field.alpha[y, seam_col - 1])
        ab_px = float(field.alpha[y, seam_col])
        empty_a = aa_px <= alpha_limit
        empty_b = ab_px <= alpha_limit

        if empty_a and empty_b:
            limited.append({"pos": ly, "reason": "transparent"})
            continue
        if empty_a or empty_b:
            color_pos.append(ly); color_val.append(255.0)
            limited.append({"pos": ly, "reason": "one-sided-alpha"})
            continue

        dist = float(np.linalg.norm(
            field.rgb[y, seam_col - 1] - field.rgb[y, seam_col]))
        if dist > color_floor:
            color_pos.append(ly); color_val.append(dist)

        ang_a, e_a, c_a = _dominant(*ja)
        ang_b, e_b, c_b = _dominant(*jb)
        if e_a < e_min or e_b < e_min or c_a < 0.3 or c_b < 0.3:
            if ly < margin or ly >= h - margin:
                limited.append({"pos": ly, "reason": "flat-region"})
            continue
        cross = _angle_diff(ang_a, ang_b)
        if cross > angle_lim:
            # 接缝端部的窗口被画布边界截断，梯度不完整：走向判断证据
            # 不足，记为 limited 而不是疑点
            if ly < margin or ly >= h - margin:
                limited.append({"pos": ly, "reason": "edge-window"})
                continue
            ori_pos.append(ly); ori_val.append(np.rad2deg(cross))

    endpoint_limited = [z for z in limited
                        if z["pos"] < margin or z["pos"] >= h - margin]
    flags = [{"kind": "color", **r}
             for r in _group_runs(color_pos, color_val, long_min)]
    flags += [{"kind": "orientation", **r}
              for r in _group_runs(ori_pos, ori_val, long_min)]
    return {
        "length": h, "flags": flags, "limited": limited,
        "endpoint_limited": endpoint_limited,
        "color_baseline": round(base, 2),
        "color_score": round(float(np.mean(color_val)) if color_val else 0.0, 2),
        "orientation_score": round(float(np.mean(ori_val)) if ori_val else 0.0, 2),
        "color_samples": len(color_pos),
        "orientation_samples": len(ori_pos),
    }


# ---------------------------------------------------------------- 可疑切边

def cut_candidates(tile: np.ndarray, orientation: str, *,
                   color_limit=60, angle_limit=25, alpha_limit=16,
                   long_min=6, margin=4, top=5):
    """把每个可能的切边（周期换起点）当接缝评分。

    用双倍拼接（rolled+rolled）在中间取接缝，使接缝两侧都有真实梯度，
    消除单瓦片 Sobel 边界零梯度的影响。
    """
    n = tile.shape[1] if orientation == "v" else tile.shape[0]
    kw = dict(color_limit=color_limit, angle_limit=angle_limit,
              alpha_limit=alpha_limit, long_min=long_min, margin=margin)
    results = []
    for k in range(n):
        rolled = (np.roll(tile, -k, axis=1) if orientation == "v"
                  else np.roll(tile, -k, axis=0))
        if orientation == "v":
            doubled = np.concatenate([rolled, rolled], axis=1)
            f = TensorField.build(doubled)
            rep = _scan_vertical_global(f, rolled.shape[1], 0,
                                        rolled.shape[0], **kw)
        else:
            doubled = np.concatenate([rolled, rolled], axis=0)
            f = TensorField.build(doubled)
            swapped = _swap_field(f)
            rep = _scan_vertical_global(swapped, rolled.shape[0], 0,
                                        rolled.shape[1], **kw)
        combined = rep["color_score"] / max(color_limit, 1) + \
            rep["orientation_score"] / max(angle_limit, 1)
        results.append({"offset": k,
                        "color_score": rep["color_score"],
                        "orientation_score": rep["orientation_score"],
                        "combined": round(combined, 3),
                        "current": k == 0})
    ranked = sorted(results, key=lambda z: z["combined"])
    for rank, item in enumerate(ranked):
        item["rank"] = rank
    worst = sorted(results, key=lambda z: -z["combined"])[:3]
    return ranked[:top], worst


def _swap_field(f: TensorField) -> TensorField:
    return TensorField(
        f.rgb.swapaxes(0, 1), f.alpha.swapaxes(0, 1),
        f.ixx.swapaxes(0, 1), f.iyy.swapaxes(0, 1),
        f.ixy.swapaxes(0, 1), f.edge_energy)


# ---------------------------------------------------------------- 角点

def _local_scores(field: TensorField, seam_col, seam_row, radius,
                  vertical, angle_limit, color_limit, alpha_limit):
    angle_lim = np.deg2rad(angle_limit)
    color_dists, angle_diffs = [], []
    if vertical:
        for y in range(seam_row - radius, seam_row + radius + 1):
            if not (0 <= y < field.rgb.shape[0]):
                continue
            if (field.alpha[y, seam_col - 1] <= alpha_limit or
                    field.alpha[y, seam_col] <= alpha_limit):
                continue
            color_dists.append(float(np.linalg.norm(
                field.rgb[y, seam_col - 1] - field.rgb[y, seam_col])))
            ja = field.window(y - R_ALONG, seam_col - 1 - R_ACROSS,
                              y + R_ALONG, seam_col - 1)
            jb = field.window(y - R_ALONG, seam_col,
                              y + R_ALONG, seam_col + R_ACROSS)
            aa, ea, ca = _dominant(*ja); ab, eb, cb = _dominant(*jb)
            if ea > 0 and eb > 0 and ca > 0.3 and cb > 0.3:
                angle_diffs.append(np.rad2deg(_angle_diff(aa, ab)))
    else:
        for x in range(seam_col - radius, seam_col + radius + 1):
            if not (0 <= x < field.rgb.shape[1]):
                continue
            if (field.alpha[seam_row - 1, x] <= alpha_limit or
                    field.alpha[seam_row, x] <= alpha_limit):
                continue
            color_dists.append(float(np.linalg.norm(
                field.rgb[seam_row - 1, x] - field.rgb[seam_row, x])))
            ja = field.window(seam_row - 1 - R_ACROSS, x - R_ALONG,
                              seam_row - 1, x + R_ALONG)
            jb = field.window(seam_row, x - R_ALONG,
                              seam_row + R_ACROSS, x + R_ALONG)
            aa, ea, ca = _dominant(*ja); ab, eb, cb = _dominant(*jb)
            if ea > 0 and eb > 0 and ca > 0.3 and cb > 0.3:
                angle_diffs.append(np.rad2deg(_angle_diff(aa, ab)))
    color_mean = round(float(np.mean(color_dists)), 2) if color_dists else None
    angle_mean = round(float(np.mean(angle_diffs)), 2) if angle_diffs else None
    return {
        "color_mean": color_mean,
        "angle_mean": angle_mean,
        "samples": len(color_dists),
        "over_color_limit": color_mean is not None and color_mean > color_limit,
        "over_angle_limit": angle_mean is not None and angle_mean > angle_limit,
    }


def corner_report(canvas, cols, rows, cell_meta, *, angle_limit=25,
                  color_limit=60, alpha_limit=16, radius=6):
    field = TensorField.build(canvas)
    th, tw = canvas.shape[0] // rows, canvas.shape[1] // cols
    out = []
    for cr in range(rows - 1):
        for cc in range(cols - 1):
            sy, sx = (cr + 1) * th, (cc + 1) * tw
            ids = {"tl": cr * cols + cc, "tr": cr * cols + cc + 1,
                   "bl": (cr + 1) * cols + cc,
                   "br": (cr + 1) * cols + cc + 1}
            cells = {}
            for name, idx in ids.items():
                meta = cell_meta[idx]
                r0, c0 = divmod(idx, cols)
                ly, lx = {"tl": (0, 0), "tr": (0, tw - 1),
                          "bl": (th - 1, 0),
                          "br": (th - 1, tw - 1)}[name]
                oy, ox = inverse_point(ly, lx, meta["rot"], meta["flip_h"],
                                       meta["src_h"], meta["src_w"])
                ys, xs = [], []
                for yy in range(max(0, ly - radius), min(th, ly + radius + 1)):
                    for xx in range(max(0, lx - radius), min(tw, lx + radius + 1)):
                        py, px = inverse_point(yy, xx, meta["rot"],
                                               meta["flip_h"],
                                               meta["src_h"], meta["src_w"])
                        ys.append(py); xs.append(px)
                cells[name] = {
                    "cell_index": idx, "grid_position": [r0, c0],
                    "rot": meta["rot"], "flip_h": meta["flip_h"],
                    "source_point": [oy, ox],
                    "source_bbox": [min(ys), min(xs), max(ys), max(xs)],
                }
            vert = _local_scores(field, sx, sy, radius, True,
                                 angle_limit, color_limit, alpha_limit)
            horiz = _local_scores(field, sx, sy, radius, False,
                                  angle_limit, color_limit, alpha_limit)
            out.append({"corner": [cr, cc], "canvas_point": [sy, sx],
                        "cells": cells,
                        "vertical_seam": vert, "horizontal_seam": horiz})
    return out


# ---------------------------------------------------------------- 总入口

def analyze(tiles, cols, rows, cell_meta, *,
            color_limit=60, angle_limit=25, alpha_limit=16,
            sparse_tile=0.25, long_min=6, margin=4):
    th, tw = tiles[0].shape[:2]
    canvas = np.zeros((rows * th, cols * tw, 4), dtype=np.uint8)
    occupancy = []
    for idx, tile in enumerate(tiles):
        r, c = divmod(idx, cols)
        canvas[r * th:(r + 1) * th, c * tw:(c + 1) * tw] = tile
        occupancy.append(float(np.count_nonzero(tile[:, :, 3] > alpha_limit)
                               / tile[:, :, 3].size))

    field = TensorField.build(canvas)
    kw = dict(color_limit=color_limit, angle_limit=angle_limit,
              alpha_limit=alpha_limit, long_min=long_min, margin=margin)
    seams_v, seams_h = [], []

    for r in range(rows):
        for c in range(cols - 1):
            seam_col = (c + 1) * tw
            rep = _scan_vertical_global(field, seam_col,
                                        r * th, (r + 1) * th, **kw)
            rep.update(kind="v", index=len(seams_v),
                       cells=[r * cols + c, r * cols + c + 1],
                       grid_line=(r, c), seam_canvas=seam_col)
            seams_v.append(rep)

    swapped = _swap_field(field)
    for r in range(rows - 1):
        for c in range(cols):
            seam_row = (r + 1) * th
            # 交换轴后：旧行变新列，沿旧 x 的范围变为新行扫描区间
            rep = _scan_vertical_global(
                swapped, seam_row, c * tw, (c + 1) * tw, **kw)
            rep.update(kind="h", index=len(seams_h),
                       cells=[r * cols + c, (r + 1) * cols + c],
                       grid_line=(r, c), seam_canvas=seam_row)
            seams_h.append(rep)

    for rep in seams_v + seams_h:
        rep["sparse_cells"] = [i for i in rep["cells"]
                               if occupancy[i] < sparse_tile]

    corners = corner_report(canvas, cols, rows, cell_meta,
                            angle_limit=angle_limit,
                            color_limit=color_limit,
                            alpha_limit=alpha_limit)
    all_flags = [{"seam_kind": rep["kind"], "seam_index": rep["index"], **f}
                 for rep in seams_v + seams_h for f in rep["flags"]]
    summary = {
        "color_flags": sum(1 for f in all_flags if f["kind"] == "color"),
        "orientation_flags": sum(1 for f in all_flags
                                 if f["kind"] == "orientation"),
        "speckles": sum(1 for f in all_flags if f["shape"] == "speckle"),
        "long_runs": sum(1 for f in all_flags if f["shape"] == "long"),
        "limited_seam_positions": sum(len(s["limited"])
                                      for s in seams_v + seams_h),
    }
    return {"seams_v": seams_v, "seams_h": seams_h,
            "flags": all_flags, "corners": corners,
            "occupancy": [round(o, 3) for o in occupancy],
            "tile_size": [th, tw], "summary": summary,
            "params": dict(color_limit=color_limit,
                           angle_limit=angle_limit,
                           alpha_limit=alpha_limit,
                           sparse_tile=sparse_tile,
                           long_min=long_min, margin=margin)}
