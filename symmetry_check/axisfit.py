"""候选对称轴搜索（粗到细）与稳定性判断。

只用 numpy + PIL：在缩小图上对 (倾角 θ, 法向偏移 offset) 做网格搜索，
对少数候选做局部细化，最后在原图分辨率上复评。估计不稳时不给唯一结论，
而是返回多个候选。
"""

from __future__ import annotations

from dataclasses import dataclass
import math
import numpy as np

from .geometry import Axis
from .imaging import reflect_image, image_center, downscale_rgba


@dataclass
class AxisScore:
    axis: Axis
    trim_diff: float       # 可比较区色差（去最高 15% 后的均值，0..255）
    coverage: float        # 可比较像素 / 源有效像素
    missing_ratio: float   # 单边有效像素 / 源有效像素
    score: float           # 综合分，越小越好

    def as_dict(self) -> dict:
        return {"theta_deg": round(self.axis.theta_deg, 4),
                "offset_px": round(self.axis.offset, 3),
                "trim_diff_0_255": round(self.trim_diff, 3),
                "coverage": round(self.coverage, 4),
                "missing_ratio": round(self.missing_ratio, 4),
                "score": round(self.score, 3)}


@dataclass
class FitResult:
    best: AxisScore | None
    verdict: str                       # ok / unstable / insufficient
    reason: str
    candidates: list[AxisScore]        # 已在原图分辨率复评的候选
    theta_grid: np.ndarray             # 粗搜索网格（供界面画分数面）
    offset_grid: np.ndarray            # 缩小图坐标的偏移网格
    score_surface: np.ndarray          # 与网格对齐，失败位置为 nan
    search_scale: float                # 缩小图 / 原图 的边长比例

    @property
    def runner_up(self) -> AxisScore | None:
        return self.candidates[1] if len(self.candidates) > 1 else None


def _light_score(img: np.ndarray, theta: float, offset: float,
                 center: np.ndarray, alpha_thresh: int,
                 min_coverage_gate: float) -> AxisScore | None:
    """一次反射 + 掩膜统计，不做连通域/可视化，供网格搜索高频调用。"""
    axis = Axis(theta, offset)
    mir = reflect_image(img, axis, center)
    ma = img[..., 3] > alpha_thresh
    mb = mir[..., 3] > alpha_thresh
    src_area = max(int(ma.sum()), 1)
    both = ma & mb
    coverage = float(both.sum()) / src_area
    missing_ratio = float(np.count_nonzero(ma ^ mb)) / src_area
    if both.sum() < 64 or coverage < min_coverage_gate:
        return None
    diff = np.abs(img[..., :3].astype(np.float64)
                  - mir[..., :3].astype(np.float64)).mean(axis=2)[both]
    keep = max(1, int(round(len(diff) * 0.85)))
    trim = float(np.sort(diff)[:keep].mean())
    # 单边无对应（缺口、画面外、独有内容）必须计入分数，否则把轴转到
    # 两边几乎不相交就能用极小色差骗过检验。
    score = trim + 60.0 * missing_ratio + 255.0 * max(0.0, 0.5 - coverage)
    return AxisScore(axis=axis, trim_diff=trim, coverage=coverage,
                     missing_ratio=missing_ratio, score=score)


def _distinct(cands: list[AxisScore], s: AxisScore,
              theta_tol: float, off_tol: float) -> bool:
    return all(abs(s.axis.theta_deg - c.axis.theta_deg) > theta_tol
               or abs(s.axis.offset - c.axis.offset) > off_tol
               for c in cands)


def fit_axis(img: np.ndarray, *,
             theta_range: float = 30.0,
             offset_frac: float = 0.25,
             search_max_side: int = 220,
             alpha_thresh: int = 16,
             unstable_rel_margin: float = 0.12,
             unstable_abs_margin: float = 3.0,
             min_coverage: float = 0.5,
             min_alpha_fraction: float = 0.02) -> FitResult:
    """估计最可能的镜像轴。

    参数
    ----
    theta_range: 在 ±该角度（相对竖直轴）内搜索。
    offset_frac: 偏移搜索范围为 ±offset_frac * 图像长边。
    """
    h, w = img.shape[:2]
    long_side = max(h, w)
    alpha_frac = float((img[..., 3] > alpha_thresh).sum()) / (h * w)
    if alpha_frac < min_alpha_fraction:
        return FitResult(None, "insufficient",
                         f"有效像素仅占 {alpha_frac:.2%}，内容太少，无法可靠定轴",
                         [], np.array([]), np.array([]), np.empty((0, 0)), 1.0)

    small = downscale_rgba(img, search_max_side)
    sh, sw = small.shape[:2]
    scenter = image_center(small)
    s_long = max(sh, sw)
    scale = s_long / long_side

    thetas = np.arange(-theta_range, theta_range + 1e-9, 2.0)
    off_max = offset_frac * s_long
    offsets = np.linspace(-off_max, off_max, 11)
    surface = np.full((len(thetas), len(offsets)), np.nan)
    coarse: list[AxisScore] = []
    for i, th in enumerate(thetas):
        for j, off in enumerate(offsets):
            s = _light_score(small, float(th), float(off), scenter,
                             alpha_thresh, min_coverage * 0.7)
            if s is not None:
                surface[i, j] = s.score
                coarse.append(s)

    if not coarse:
        return FitResult(None, "insufficient",
                         "搜索范围内没有覆盖足够的候选轴",
                         [], thetas, offsets, surface, scale)

    coarse.sort(key=lambda s: s.score)
    # 取互相区分得开的前 6 个粗候选进入细化
    seeds: list[AxisScore] = []
    for s in coarse:
        if _distinct(seeds, s, 2.0, s_long * 0.04):
            seeds.append(s)
        if len(seeds) == 6:
            break

    def refine(seed: AxisScore) -> AxisScore:
        th, off = seed.axis.theta_deg, seed.axis.offset
        d_th, d_off = 1.0, s_long * 0.02
        best = seed
        for _ in range(4):
            local = []
            for th2 in np.arange(th - 2 * d_th, th + 2 * d_th + 1e-9,
                                 d_th / 2):
                for off2 in np.arange(off - 2 * d_off, off + 2 * d_off + 1e-9,
                                      d_off / 2):
                    r = _light_score(small, float(th2), float(off2), scenter,
                                     alpha_thresh, min_coverage * 0.7)
                    if r is not None:
                        local.append(r)
            if not local:
                break
            best = min(local, key=lambda r: r.score)
            th, off = best.axis.theta_deg, best.axis.offset
            d_th /= 2
            d_off /= 2
        return best

    refined = sorted((refine(s) for s in seeds), key=lambda s: s.score)
    # 细化后可能收敛到同一处，再去重，保留 3 个不同候选
    distinct: list[AxisScore] = []
    for s in refined:
        if _distinct(distinct, s, 0.75, s_long * 0.015):
            distinct.append(s)
        if len(distinct) == 3:
            break

    # 原图分辨率复评；offset 换回原图尺度
    center = image_center(img)
    full: list[AxisScore] = []
    for s in distinct:
        r = _light_score(img, s.axis.theta_deg, s.axis.offset / scale,
                         center, alpha_thresh, min_coverage * 0.7)
        if r is not None:
            full.append(r)
    if not full:
        return FitResult(None, "insufficient",
                         "候选轴在原图分辨率下覆盖不足",
                         [], thetas, offsets, surface, scale)
    full.sort(key=lambda s: s.score)
    best = full[0]

    if best.coverage < min_coverage:
        return FitResult(best, "insufficient",
                         f"最佳轴覆盖也只有 {best.coverage:.1%}，"
                         "可比较区域过小，结论不可靠",
                         full, thetas, offsets, surface, scale)

    if len(full) > 1:
        second = full[1]
        margin = second.score - best.score
        # 好拟合（分数本身很低）时，多个候选都接近 0 属正常，不算不稳；
        # 只有拟合质量本身一般、且次佳又紧咬不放时才不给唯一结论。
        if (best.score > unstable_abs_margin * 2
                and (margin < unstable_abs_margin
                     or margin / max(best.score, 1e-9) < unstable_rel_margin)):
            return FitResult(
                best, "unstable",
                f"最佳与次佳候选分数接近（差 {margin:.2f}），轴的估计不稳，"
                "请结合候选列表人工确认",
                full, thetas, offsets, surface, scale)

    return FitResult(best, "ok",
                     f"最佳轴 {best.axis.describe()}，"
                     f"可比较区平均色差 {best.trim_diff:.2f}/255，"
                     f"覆盖 {best.coverage:.1%}",
                     full, thetas, offsets, surface, scale)
