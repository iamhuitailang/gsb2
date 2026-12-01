"""执行补缝: 按计划把底声放进替换区, 并在区内做两端交叉淡化。

关键不变量 (由实现与测试共同保证):
- 输出帧数 == 输入帧数, 后面的音频一帧不挪;
- 所有写操作都落在声明的替换区 ``[start, end)`` 内, 区外样本与原文件逐样本相同;
- 左端淡化第一帧 / 右端淡化最后一帧的混合权重恰好把端点钉回原样本
  (平滑余弦曲线端点权重为 0/1), 所以名义接缝处不引入额外跳变;
- 底声左右声道按同一批源帧成对拷贝。
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from .metrics import changed_runs, max_abs_sample_diff, seam_jump, runs_within_allowed
from .planner import RegionPlan, plan_region, reconstruct_bed
from .spec import Spec, load_spec
from .wavio import read_wav_int16


@dataclass
class FillOutcome:
    spec: Spec
    sample_rate: int
    source_path: Path
    original: np.ndarray        # int16 (N, 2)
    filled: np.ndarray         # int16 (N, 2)
    zero_baseline: np.ndarray  # int16 (N, 2), 替换区直接填零
    plans: list[RegionPlan]
    usage: dict
    diff: dict


def _load_ref_audio(spec: Spec, sample_rate: int) -> dict[str, np.ndarray]:
    """加载所有被引用到的参考文件, 键为解析后的绝对路径。"""
    cache: dict[str, np.ndarray] = {}
    needed = {ref.path(spec.base_dir).resolve() for ref in spec.refs.values()}
    for path in needed:
        sr, x = read_wav_int16(path)
        if sr != sample_rate:
            raise ValueError(
                f"参考文件采样率 {sr} 与录音 {sample_rate} 不一致: {path}; "
                "本试验不做实时重采样, 请先统一采样率"
            )
        cache[str(path)] = x
    return cache


def _crossfade_region(
    work: np.ndarray,
    original_f: np.ndarray,
    bed: np.ndarray,
    plan: RegionPlan,
) -> None:
    """把一个区的底声与区内原音做两端交叉淡化, 直接写进 float 工作数组。

    曲线用余弦 S 形 (端点导数为 0):
      左端 j in [0, fi):  底声增益 g = (1-cos(pi*u))/2, u=j/(fi-1), 0->1
                          原音增益 1-g, 1->0; 首帧 g 恰为 0 -> 钉回原样本
      中段:               纯底声, 逐帧拷贝
      右端 j in [0, fo):  底声增益 h = (1+cos(pi*u))/2, 1->0
                          原音增益 1-h, 0->1; 末帧 h 恰为 0 -> 钉回原样本
    """
    r0 = plan.region.start
    r1 = plan.region.end
    fi, fo = plan.fade_in, plan.fade_out
    length = plan.length

    if fi > 0:
        u = np.arange(fi, dtype=np.float64) / (fi - 1)
        g = 0.5 * (1.0 - np.cos(np.pi * u))[:, None]   # (fi,1)
        work[r0:r0 + fi] = (
            original_f[r0:r0 + fi] * (1.0 - g) + bed[:fi].astype(np.float64) * g
        )

    mid_lo = r0 + fi
    mid_hi = r1 - fo
    if mid_hi > mid_lo:
        work[mid_lo:mid_hi] = bed[fi:length - fo].astype(np.float64)

    if fo > 0:
        u = np.arange(fo, dtype=np.float64) / (fo - 1)
        h = 0.5 * (1.0 + np.cos(np.pi * u))[:, None]   # 底声增益 1 -> 0
        bed_tail = bed[length - fo:length].astype(np.float64)
        work[r1 - fo:r1] = (
            original_f[r1 - fo:r1] * (1.0 - h) + bed_tail * h
        )


def build_fill(spec_path: str | Path) -> FillOutcome:
    spec = load_spec(spec_path)
    source_path = spec.source_path().resolve()
    sr, original = read_wav_int16(source_path)
    if spec.sample_rate is not None and spec.sample_rate != sr:
        raise ValueError(f"规格声明采样率 {spec.sample_rate} 与文件实际 {sr} 不一致")

    n_frames = original.shape[0]
    for r in spec.regions:
        if r.end > n_frames:
            raise ValueError(
                f"替换区 {r.id} 结束帧 {r.end} 超出文件长度 {n_frames}"
            )

    ref_audio = _load_ref_audio(spec, sr)
    plans = [plan_region(r, spec, sr) for r in spec.regions]

    # float 工作数组以 int16 量程表示; 区外保持的是整数值, 最后 rint 往返无损。
    work = original.astype(np.float64)
    original_f = original.astype(np.float64)

    for plan in plans:
        bed = reconstruct_bed(plan, ref_audio)
        _crossfade_region(work, original_f, bed, plan)

    filled = np.clip(np.rint(work), -32768, 32767).astype(np.int16)

    zero_baseline = original.copy()
    for r in spec.regions:
        zero_baseline[r.start:r.end] = 0

    usage = _build_usage(spec, sr, plans, n_frames)
    diff = _build_diff(spec, sr, original, filled, zero_baseline, plans)

    return FillOutcome(
        spec=spec,
        sample_rate=sr,
        source_path=source_path,
        original=original,
        filled=filled,
        zero_baseline=zero_baseline,
        plans=plans,
        usage=usage,
        diff=diff,
    )


def _build_usage(spec: Spec, sr: int, plans: list[RegionPlan], n_frames: int) -> dict:
    return {
        "tool": "bedfill",
        "schema": "bedfill-usage-v1",
        "spec": str(spec.path),
        "source": str(spec.source_path().resolve()),
        "sample_rate": sr,
        "source_frames": n_frames,
        "note": (
            "pieces 是逐段精确拷贝映射: dest_* 相对替换区起点, ref_* 是源文件帧下标; "
            "boundaries 记录重新取料(重复/拼接/循环)的落点, absolute_sample 是输出 wav "
            "中的绝对帧位置。左右声道在同一次切片拷贝中成对保留。"
        ),
        "regions": [
            {
                "id": p.region.id,
                "start_sample": p.region.start,
                "end_sample": p.region.end,
                "start_seconds": p.region.start / sr,
                "end_seconds": p.region.end / sr,
                "length_samples": p.length,
                "fade_in_ms_requested": p.region.fade_in_ms
                if p.region.fade_in_ms is not None else spec.fade_in_ms,
                "fade_out_ms_requested": p.region.fade_out_ms
                if p.region.fade_out_ms is not None else spec.fade_out_ms,
                "fade_in_samples_actual": p.fade_in,
                "fade_out_samples_actual": p.fade_out,
                "material_rule": p.rule,
                "pieces": [piece.to_dict() for piece in p.pieces],
                "restart_and_join_positions": [b.to_dict() for b in p.boundaries],
            }
            for p in plans
        ],
    }


def _build_diff(
    spec: Spec,
    sr: int,
    original: np.ndarray,
    filled: np.ndarray,
    zero: np.ndarray,
    plans: list[RegionPlan],
) -> dict:
    allowed = [(r.start, r.end) for r in spec.regions]
    runs = changed_runs(filled, original)
    region_reports = []
    for p in plans:
        r = p.region
        seams = []
        for side, cut in (("left", r.start), ("right", r.end)):
            j_orig = seam_jump(original, cut)
            j_fill = seam_jump(filled, cut)
            j_zero = seam_jump(zero, cut)
            seams.append(
                {
                    "side": side,
                    "boundary_between_frames": [cut - 1, cut],
                    "cut_sample": cut,
                    "cut_seconds": round(cut / sr, 6),
                    "original": j_orig.to_dict(),
                    "filled_bed": j_fill.to_dict(),
                    "zero_fill": j_zero.to_dict(),
                    "filled_smoother_than_zero": j_fill.max_delta < j_zero.max_delta,
                }
            )
        region_reports.append(
            {
                "id": r.id,
                "allowed_range": {"start": r.start, "end": r.end},
                "length_samples": r.length,
                "seams": seams,
            }
        )

    return {
        "tool": "bedfill",
        "schema": "bedfill-diff-v1",
        "source": str(spec.source_path().resolve()),
        "sample_rate": sr,
        "frames_original": int(original.shape[0]),
        "frames_filled": int(filled.shape[0]),
        "length_preserved": bool(original.shape[0] == filled.shape[0]),
        "allowed_change_ranges": [
            {"start": a, "end": b, "frames": b - a} for a, b in allowed
        ],
        "actual_changed_runs": runs,
        "changed_frame_count": int(sum(r["end"] - r["start"] for r in runs)),
        "all_changes_inside_allowed_ranges": runs_within_allowed(runs, allowed),
        "max_abs_sample_diff_vs_original": max_abs_sample_diff(filled, original),
        "regions": region_reports,
    }


def dump_json(path: str | Path, obj: dict) -> Path:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return path
