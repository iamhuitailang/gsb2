"""一次完整分析运行的编排。

每次运行都新建一个带时间戳的空目录, 并把本次使用的配置原样复制进去;
重新设置取样范围后是新的运行, 旧目录保持只读, 不存在旧结果混入新文件的
路径。目录内全部产物:

  <run_dir>/
    config_used.json        本次实际使用的配置(含排除项)
    run_manifest.json       输入文件清单、时间、版本、排除明细
    patches_overview.png    首帧上的采样框与质检标注
    shifts.csv              每组每帧的位移估计
    saturation.csv          每帧每块的饱和/裁切占比
    per_frame_records.csv   逐帧逐块原始统计点
    summary_<组名>.csv       每块跨帧汇总(偏差、样本数、可信标记)
    noise_fit.json          每组噪声-亮度拟合参数
    noise_curve.png         方差/标准差-亮度拟合对照图
    deviations.png          各灰块偏差与样本数图

verify 子命令还会在运行目录追加 verify_report.json(真值核对结论)。
"""

from __future__ import annotations

import json
from dataclasses import asdict
from datetime import datetime
from pathlib import Path

from . import __version__
from .config import AnalysisConfig
from .io_images import Frame, check_same_shape, load_group
from .qc import estimate_frame_shifts
from .report import (
    write_csv,
    write_deviation_figure,
    write_noise_figure,
    write_overview_figure,
)
from .stats import NoiseFit, PatchSummary, collect_frame_records, fit_noise_curve, summarize_patches


def _frame_excluded(name: str, patterns: set[str]) -> bool:
    return any(token and token in name for token in patterns)


def run_analysis(config: AnalysisConfig) -> dict:
    """执行分析并返回运行结果句柄(路径与内存对象)。"""
    run_dir = Path(config.output_root) / datetime.now().strftime("run_%Y%m%d_%H%M%S")
    suffix = 1
    while run_dir.exists():  # 同一秒内的连续运行也强制换新目录
        run_dir = run_dir.with_name(run_dir.name + f"_{suffix}")
        suffix += 1
    run_dir.mkdir(parents=True)

    # 1. 读入全部组, 校验同尺寸
    groups_frames: dict[str, list[Frame]] = {}
    for group in config.groups:
        groups_frames[group.name] = load_group(group.image_dir, group.pattern)
    check_same_shape(groups_frames)

    excluded_frame_tokens = set(config.exclusions.frames)
    excluded_patch_names = set(config.exclusions.patches)

    config.save(run_dir / "config_used.json")
    manifest = {
        "created_at": datetime.now().isoformat(timespec="seconds"),
        "tool_version": __version__,
        "run_dir": str(run_dir),
        "groups": {
            name: [f.path.name for f in frames]
            for name, frames in groups_frames.items()
        },
        "excluded_frame_tokens": sorted(excluded_frame_tokens),
        "excluded_patches": sorted(excluded_patch_names),
        "n_patches": len(config.patches),
    }

    group_results: dict[str, dict] = {}
    all_shift_rows: list[dict] = []
    all_sat_rows: list[dict] = []
    all_record_rows: list[dict] = []
    fits: dict[str, dict | None] = {}

    for group in config.groups:
        frames = groups_frames[group.name]

        # 2. 帧间位移质检
        shift_report = estimate_frame_shifts(frames, config.shift_tol)
        shift_flagged = {
            r["frame"] for r in shift_report["records"] if r["shift_flag"]
        }
        for r in shift_report["records"]:
            all_shift_rows.append({"group": group.name, **r})

        # 3. 逐帧逐块统计(含饱和标注)
        records = collect_frame_records(
            frames, config.patches, config.shading_degree,
            config.sat_level, config.sat_frac,
        )
        for rec in records:
            all_sat_rows.append({
                "group": group.name,
                "frame": rec["frame"],
                "patch": rec["patch"],
                "sat_frac": rec["sat_frac"],
                "clip_low_frac": rec["clip_low_frac"],
                "max_value": rec["max_value"],
                "min_value": rec["min_value"],
                "saturated": rec["saturated"],
            })
            all_record_rows.append({"group": group.name, **rec})

        # 4. 跨帧汇总, 应用全部排除规则
        manual_excluded = {
            f.path.name for f in frames
            if _frame_excluded(f.path.name, excluded_frame_tokens)
        }
        summaries = summarize_patches(
            records, config.patches,
            excluded_frames=manual_excluded,
            excluded_patches=excluded_patch_names,
            shift_flagged_frames=shift_flagged,
        )
        fit = fit_noise_curve(summaries)

        write_csv(
            run_dir / f"summary_{group.name}.csv",
            [_summary_row(s) for s in summaries],
        )
        fits[group.name] = _fit_dict(fit)

        group_results[group.name] = {
            "frames": frames,
            "shift_report": shift_report,
            "summaries": summaries,
            "fit": fit,
        }

    (run_dir / "noise_fit.json").write_text(
        json.dumps(fits, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    # 5. 全局明细表
    write_csv(run_dir / "shifts.csv", all_shift_rows)
    write_csv(run_dir / "saturation.csv", all_sat_rows)
    write_csv(run_dir / "per_frame_records.csv", all_record_rows)

    # 6. 出图
    write_overview_figure(run_dir / "patches_overview.png", config, group_results)
    write_noise_figure(run_dir / "noise_curve.png", group_results)
    write_deviation_figure(run_dir / "deviations.png", config, group_results)

    manifest["outputs"] = sorted(p.name for p in run_dir.iterdir())
    (run_dir / "run_manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    return {"run_dir": run_dir, "manifest": manifest, "groups": group_results}


def _summary_row(s: PatchSummary) -> dict:
    return asdict(s)


def _fit_dict(fit: NoiseFit | None) -> dict | None:
    return None if fit is None else asdict(fit)
