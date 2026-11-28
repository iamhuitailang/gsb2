"""灰块跨帧统计与噪声-亮度简化关系拟合。

两条噪声分量分开报告:
- 暗部底噪 floor: 与亮度无关的读数噪声(读出噪声/量化噪声), 用方差-亮度
  线性关系的截距表示;
- 随亮度增长的波动: 光子散粒噪声类贡献, 方差随均值线性增长, 用斜率表示。

拟合在"空间残差方差 vs 均值"空间做最小二乘(散粒噪声本身就是方差线性)。
之所以不用帧间方差: 逐像素噪声在求块均值时被平均掉约 1/N(块内像素数),
帧间方差无法直接对应逐像素 σ²; 而每帧去底色后的空间残差有上万个样本,
是逐像素噪声方差的直接估计。报告时把截距/拟合值换算回标准差, 与块级
spatial_std/temporal_std 同量纲; 帧间波动仍单独统计, 供判断光源稳定性。
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

from .config import Patch
from .io_images import Frame
from .qc import mark_saturation, patch_clip_stats
from .shading import frame_patch_stats


@dataclass
class PatchSummary:
    patch: str
    nominal: float | None
    mean_level: float          # 跨帧块均值的平均(亮度读数)
    temporal_std: float        # 帧间波动: 各帧块均值的标准差
    spatial_std: float         # 空间颗粒: 各帧去底色残差 std 的合并值
    total_std: float           # 综合波动 sqrt(temporal^2 + spatial^2)
    shading_span: float        # 平均底色极差, 证明底色已被隔离在噪声之外
    mean_dev: float            # 相对标称值的偏差(灰度级); 无标称则为 nan
    mean_dev_pct: float        # 相对标称值的百分比偏差; 无标称则为 nan
    n_frames: int              # 实际参与统计的帧数(样本数)
    n_pixels_per_frame: int
    sat_frac_max: float
    trusted: bool
    reasons: list[str] = field(default_factory=list)


def collect_frame_records(
    frames: list[Frame],
    patches: list[Patch],
    degree: int,
    sat_level: float,
    sat_frac: float,
) -> list[dict]:
    """逐帧逐块取原始统计, 并标注饱和。"""
    sat = mark_saturation(frames, patches, sat_level, sat_frac)
    records: list[dict] = []
    for fi, frame in enumerate(frames):
        for patch in patches:
            block = frame.data[patch.y0:patch.y1, patch.x0:patch.x1]
            stats = frame_patch_stats(block, degree)
            clip = patch_clip_stats(block, sat_level)
            records.append({
                "frame_index": fi,
                "frame": frame.path.name,
                "patch": patch.name,
                "trusted": not sat["saturated"][fi][patch.name],
                "saturated": sat["saturated"][fi][patch.name],
                **stats,
                **clip,
            })
    return records


def summarize_patches(
    records: list[dict],
    patches: list[Patch],
    excluded_frames: set[str],
    excluded_patches: set[str],
    shift_flagged_frames: set[str],
) -> list[PatchSummary]:
    """按块汇总跨帧统计。不可信帧(手动排除/位移/饱和)不参与。"""
    by_patch: dict[str, list[dict]] = {p.name: [] for p in patches}
    for rec in records:
        by_patch[rec["patch"]].append(rec)

    summaries: list[PatchSummary] = []
    for patch in patches:
        rows = by_patch[patch.name]
        kept: list[dict] = []
        reasons: list[str] = []
        for rec in rows:
            why = []
            if rec["frame"] in excluded_frames:
                why.append("手动排除帧")
            if rec["frame"] in shift_flagged_frames:
                why.append("帧间位移超限")
            if rec["saturated"]:
                why.append("接近饱和/裁切")
            if patch.name in excluded_patches:
                why.append("手动排除块")
            if why:
                reasons.append(f"{rec['frame']}: {', '.join(why)}")
            else:
                kept.append(rec)

        n_frames = len(kept)
        if n_frames == 0:
            summaries.append(PatchSummary(
                patch=patch.name, nominal=patch.nominal,
                mean_level=float("nan"), temporal_std=float("nan"),
                spatial_std=float("nan"), total_std=float("nan"),
                shading_span=float("nan"), mean_dev=float("nan"),
                mean_dev_pct=float("nan"), n_frames=0,
                n_pixels_per_frame=patch.area,
                sat_frac_max=max(r["sat_frac"] for r in rows),
                trusted=False, reasons=reasons or ["无可用帧"],
            ))
            continue

        means = np.array([r["mean"] for r in kept])
        spatials = np.array([r["spatial_std"] for r in kept])
        spans = np.array([r["shading_span"] for r in kept])
        # 合并空间方差: 各帧残差方差的平均(每帧自由度相同, 直接均值)
        spatial_merged = float(np.sqrt(np.mean(spatials ** 2)))
        temporal = float(means.std(ddof=1)) if n_frames > 1 else 0.0
        mean_level = float(means.mean())

        if patch.nominal is not None:
            mean_dev = mean_level - float(patch.nominal)
            mean_dev_pct = 100.0 * mean_dev / float(patch.nominal)
        else:
            mean_dev = float("nan")
            mean_dev_pct = float("nan")

        summaries.append(PatchSummary(
            patch=patch.name,
            nominal=patch.nominal,
            mean_level=mean_level,
            temporal_std=temporal,
            spatial_std=spatial_merged,
            total_std=float(np.hypot(temporal, spatial_merged)),
            shading_span=float(spans.mean()),
            mean_dev=mean_dev,
            mean_dev_pct=mean_dev_pct,
            n_frames=n_frames,
            n_pixels_per_frame=patch.area,
            sat_frac_max=float(max(r["sat_frac"] for r in kept)),
            trusted=True,
            reasons=reasons,
        ))
    return summaries


@dataclass
class NoiseFit:
    """空间残差方差(σ²) 对亮度(μ) 的线性拟合: σ² = floor + slope * μ。

    用空间颗粒而非帧间波动拟合: 合成与真实噪声模型都是逐像素的, 块均值会把
    逐像素噪声平均掉 1/N(块内像素数), 帧间方差无法直接对应逐像素 σ²;
    空间残差每帧有上万个样本, 是逐像素噪声方差的直接估计。
    """

    floor_var: float
    floor_std: float           # 暗部底噪, 换算为标准差
    slope: float               # 随亮度增长项的斜率(方差/灰度级)
    r_squared: float
    n_patches: int
    residual_max_std: float    # 最大拟合残差(标准差量纲)
    residual_rms_std: float    # 拟合残差 RMS(标准差量纲)


def fit_noise_curve(summaries: list[PatchSummary]) -> NoiseFit | None:
    """只用可信且有 >=2 帧的块, 对空间残差方差做加权最小二乘。"""
    usable = [s for s in summaries if s.trusted and s.n_frames >= 2]
    if len(usable) < 2:
        return None
    x = np.array([s.mean_level for s in usable])
    y = np.array([s.spatial_std ** 2 for s in usable])
    design = np.column_stack([np.ones_like(x), x])
    coef, *_ = np.linalg.lstsq(design, y, rcond=None)
    floor_var, slope = float(coef[0]), float(coef[1])
    pred = design @ coef
    ss_res = float(np.sum((y - pred) ** 2))
    ss_tot = float(np.sum((y - y.mean()) ** 2))
    r2 = 1.0 - ss_res / ss_tot if ss_tot > 0 else float("nan")
    resid_std = np.sqrt(np.abs(y - pred))
    return NoiseFit(
        floor_var=max(floor_var, 0.0),
        floor_std=float(np.sqrt(max(floor_var, 0.0))),
        slope=slope,
        r_squared=r2,
        n_patches=len(usable),
        residual_max_std=float(resid_std.max()),
        residual_rms_std=float(np.sqrt(np.mean(resid_std ** 2))),
    )
