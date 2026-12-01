"""把 FillOutcome 落成可查看的产物: usage/diff JSON、中文 Markdown 报告、
每处替换区的补前/补后/填零试听片段, 以及近距对照的逐样本 CSV。
"""
from __future__ import annotations

import csv
import json
from pathlib import Path

import numpy as np

from .filler import FillOutcome, dump_json
from .wavio import write_wav_int16


def write_artifacts(
    outcome: FillOutcome,
    out_wav: str | Path,
    *,
    write_zero: bool = True,
    write_clips: bool = True,
    clip_margin_ms: float = 120.0,
) -> dict[str, Path]:
    """写出 filled wav、零填基线、usage/diff JSON、Markdown 报告和试听片段。

    返回各类产物路径。
    """
    out_wav = Path(out_wav)
    out_wav.parent.mkdir(parents=True, exist_ok=True)
    write_wav_int16(out_wav, outcome.sample_rate, outcome.filled)

    paths: dict[str, Path] = {"filled": out_wav}

    stem = out_wav.stem
    usage_path = out_wav.with_name(f"{stem}_usage.json")
    diff_path = out_wav.with_name(f"{stem}_diff.json")
    md_path = out_wav.with_name(f"{stem}_report.md")
    dump_json(usage_path, outcome.usage)
    dump_json(diff_path, outcome.diff)
    paths["usage"] = usage_path
    paths["diff"] = diff_path
    paths["report_md"] = write_markdown_report(md_path, outcome)

    # 可选的波形对比图 (没装 matplotlib 时返回 None, 不影响主流程)。
    try:
        from .plot import write_comparison_png

        png_path = out_wav.with_name(f"{stem}_comparison.png")
        if write_comparison_png(png_path, outcome) is not None:
            paths["comparison_png"] = png_path
    except Exception:
        pass

    if write_zero:
        zero_path = out_wav.with_name(f"{stem}_zerofill.wav")
        write_wav_int16(zero_path, outcome.sample_rate, outcome.zero_baseline)
        paths["zero"] = zero_path

    if write_clips:
        clips_dir = out_wav.parent / "audition" / stem
        paths["clips_dir"] = write_audition_clips(
            clips_dir, outcome, margin_ms=clip_margin_ms
        )

    return paths


def write_markdown_report(path: str | Path, outcome: FillOutcome) -> Path:
    sr = outcome.sample_rate
    u = outcome.usage
    d = outcome.diff
    lines: list[str] = []
    lines.append("# 底声补缝试验报告")
    lines.append("")
    lines.append(f"- 源文件: `{u['source']}`")
    lines.append(f"- 采样率: {sr} Hz; 源帧数: {d['frames_original']}; "
                 f"输出帧数: {d['frames_filled']} (长度不变: **{d['length_preserved']}**)")
    lines.append(f"- 实际改动帧: {d['changed_frame_count']}; "
                 f"所有改动均在声明替换区内: **{d['all_changes_inside_allowed_ranges']}**")
    lines.append("")

    lines.append("## 1. 替换区与取材规则")
    lines.append("")
    lines.append("| 区域 | 区间(样本) | 时长(s) | 淡入/淡出实际样本 | 取材规则 |")
    lines.append("|---|---|---|---|---|")
    for r in u["regions"]:
        lines.append(
            f"| `{r['id']}` | [{r['start_sample']}, {r['end_sample']}) "
            f"({r['length_samples']}) | {r['length_samples'] / sr:.3f} | "
            f"{r['fade_in_samples_actual']} / {r['fade_out_samples_actual']} | "
            f"{r['material_rule']} |"
        )
    lines.append("")

    lines.append("## 2. 每处使用的参考区间 (pieces 与重复/拼接落点)")
    lines.append("")
    for r in u["regions"]:
        lines.append(f"### 区域 `{r['id']}`  目标 [{r['start_sample']}, {r['end_sample']})")
        lines.append("")
        lines.append("| # | 参考 | 源区间 [start,end) | 源时长 | 目标偏移 [dest) | 轮次 | 类型 |")
        lines.append("|---|---|---|---|---|---|---|")
        for p in r["pieces"]:
            lines.append(
                f"| {p['seq']} | `{p['ref_id']}` | "
                f"[{p['ref_start']}, {p['ref_end']}) | {p['ref_end'] - p['ref_start']} | "
                f"[{p['dest_start']}, {p['dest_end']}) | {p['pass_index']} | {p['kind']} |"
            )
        lines.append("")
        if r["restart_and_join_positions"]:
            lines.append("重复/拼接落点 (输出 wav 绝对样本位置):")
            lines.append("")
            lines.append("| 目标偏移 | 绝对样本 | 秒 | 参考 | 类型 |")
            lines.append("|---|---|---|---|---|")
            for b in r["restart_and_join_positions"]:
                lines.append(
                    f"| {b['dest_offset']} | {b['absolute_sample']} | "
                    f"{b['absolute_sample'] / sr:.4f} | `{b['ref_id']}` | {b['kind']} |"
                )
            lines.append("")
        else:
            lines.append("参考长度足够, 无重复/拼接落点。")
            lines.append("")

    lines.append("## 3. 接缝处实际跳了多少 (相邻帧最大绝对差, int16 量程)")
    lines.append("")
    lines.append("> 名义接缝在边界帧 `cut-1` 与 `cut` 之间。本工具的区内交叉淡化把")
    lines.append("> 端点钉回原样本, 因此 `filled_bed` 列与 `original` 相同; 直接填零在")
    lines.append("> 边界上是话音样本 -> 0 的硬跳。")
    lines.append("")
    lines.append("| 区域 | 端 | cut | 原文件 | 补底声 | 直接填零 | 补后更平顺 |")
    lines.append("|---|---|---|---|---|---|---|")
    for r in d["regions"]:
        for s in r["seams"]:
            lines.append(
                f"| `{r['id']}` | {s['side']} | {s['cut_sample']} | "
                f"{s['original']['max_abs_delta']} "
                f"(L {s['original']['left_channel_delta']}, R {s['original']['right_channel_delta']}) | "
                f"{s['filled_bed']['max_abs_delta']} "
                f"(L {s['filled_bed']['left_channel_delta']}, R {s['filled_bed']['right_channel_delta']}) | "
                f"{s['zero_fill']['max_abs_delta']} "
                f"(L {s['zero_fill']['left_channel_delta']}, R {s['zero_fill']['right_channel_delta']}) | "
                f"{'✅' if s['filled_smoother_than_zero'] else '❌'} |"
            )
    lines.append("")

    lines.append("## 4. 允许改动的位置 vs 实际改动")
    lines.append("")
    lines.append("声明允许改动的替换区:")
    for rng in d["allowed_change_ranges"]:
        lines.append(f"- `[{rng['start']}, {rng['end']})` ({rng['frames']} 帧)")
    lines.append("")
    lines.append("实际与原文件不同的帧游程 (应全部是上面区间的子集):")
    for run in d["actual_changed_runs"]:
        lines.append(f"- `[{run['start']}, {run['end']})` ({run['end'] - run['start']} 帧)")
    if not d["actual_changed_runs"]:
        lines.append("- (无)")
    lines.append("")
    lines.append("## 5. 试听片段")
    lines.append("")
    lines.append("每个区域在 `audition/<输出名>/` 下生成 `*__before.wav` (原片段)、")
    lines.append("`*__after.wav` (补底声后)、`*__zerofill.wav` (直接填零对照),")
    lines.append("片段前后各留 120 ms 上下文。也可用:")
    lines.append("")
    lines.append("```bash")
    lines.append("python -m bedfill.cli listen --spec <规格.json> --region <区域id> --play")
    lines.append("```")
    lines.append("")

    path = Path(path)
    path.write_text("\n".join(lines), encoding="utf-8")
    return path


def write_audition_clips(
    clips_dir: str | Path,
    outcome: FillOutcome,
    margin_ms: float = 120.0,
) -> Path:
    """为每个替换区导出 before/after/zerofill 三个试听 wav (带上下文余量)。"""
    clips_dir = Path(clips_dir)
    clips_dir.mkdir(parents=True, exist_ok=True)
    margin = int(round(margin_ms * outcome.sample_rate / 1000.0))
    for p in outcome.plans:
        r = p.region
        lo = max(0, r.start - margin)
        hi = min(outcome.original.shape[0], r.end + margin)
        base = clips_dir / f"{r.id}__[{lo}-{hi}]"
        write_wav_int16(base.with_name(base.name + "__before.wav"),
                        outcome.sample_rate, outcome.original[lo:hi])
        write_wav_int16(base.with_name(base.name + "__after.wav"),
                        outcome.sample_rate, outcome.filled[lo:hi])
        write_wav_int16(base.with_name(base.name + "__zerofill.wav"),
                        outcome.sample_rate, outcome.zero_baseline[lo:hi])
    return clips_dir


def write_gap_compare_csv(
    path: str | Path,
    original: np.ndarray,
    filled: np.ndarray,
    gap_start: int,
    gap_end: int,
) -> Path:
    """把保护间隔里的每一帧逐个写成 CSV, 并标注是否与原文件完全一致。"""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="") as f:
        writer = csv.writer(f)
        writer.writerow([
            "frame_index", "position_seconds",
            "orig_left", "orig_right",
            "filled_left", "filled_right",
            "identical",
        ])
        for i in range(gap_start, gap_end):
            ol, or_ = int(original[i, 0]), int(original[i, 1])
            fl, fr = int(filled[i, 0]), int(filled[i, 1])
            writer.writerow([
                i, f"{i / 44100:.6f}",
                ol, or_, fl, fr,
                str(ol == fl and or_ == fr).lower(),
            ])
    return path


def load_json(path: str | Path) -> dict:
    return json.loads(Path(path).read_text(encoding="utf-8"))
