"""处理流水线：GUI 与命令行 / 测试共用同一套步骤，保证「所见即所导出」。"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw

from .compose import (DEFAULT_BASE, build_preview, checkerboard, composite_over,
                       load_font, side_by_side)
from .core import (CleanParams, detect_issues, estimate_matte, apply_rules,
                   flag_summary)
from .export import export_transparent_png, png_has_real_alpha, read_rgba, write_metadata, write_readout_csv
from .synthetic import (FixedSample, Workspace, build_demo_workspace,
                        make_fixed_samples, sample_refs, save_png)


@dataclass
class Bundle:
    ws: Workspace
    matte: Any
    final: Any
    issues: Any


def process_workspace(ws: Workspace) -> Bundle:
    matte = estimate_matte(ws.rgb, ws.refs, ws.params)
    final = apply_rules(matte.alpha, ws.rules, ws.rgb.shape[0], ws.rgb.shape[1],
                        policy=ws.policy, keep_strength=ws.params.keep_strength)
    issues = detect_issues(ws.rgb, final.alpha, matte, ws.refs, ws.params)
    return Bundle(ws=ws, matte=matte, final=final, issues=issues)


def workspace_meta(ws: Workspace, bundle: Bundle, png_path: Path,
                   extra: dict[str, Any] | None = None) -> dict[str, Any]:
    h, w = ws.rgb.shape[:2]
    has_alpha, size, transparent_frac = png_has_real_alpha(png_path)
    payload: dict[str, Any] = {
        "tool": "lineclean",
        "source_name": ws.name,
        "source_path": ws.source_path,
        "source_size": {"width": int(w), "height": int(h)},
        "export_size": {"width": int(size[0]), "height": int(size[1])},
        "size_matches_source": bool(size == (w, h)),
        "export_png": str(png_path),
        "png_mode_has_alpha": bool(has_alpha),
        "export_transparent_pixel_fraction": round(transparent_frac, 6),
        "params": {k: (v if not isinstance(v, np.generic) else v.item())
                   for k, v in ws.params.__dict__.items()},
        "overlap_policy": ws.policy,
        "refs": [r.to_dict() for r in ws.refs],
        "rules": [r.to_dict() for r in ws.rules],
        "stats": {
            "alpha_mean": round(float(bundle.final.alpha.mean()), 5),
            "alpha_nonzero_fraction": round(float((bundle.final.alpha > 0.02).mean()), 6),
            "keep_pixels": int((bundle.final.keep_mask > 0.5).sum()),
            "erase_pixels": int((bundle.final.erase_mask > 0.5).sum()),
            "overlap_pixels": int(bundle.final.overlap_mask.sum()),
            **flag_summary(bundle.issues),
        },
    }
    if extra:
        payload.update(extra)
    return payload


# ---------------------------------------------------------------------------
# 自带合成图：一键跑完整演示并落盘全部验证产物
# ---------------------------------------------------------------------------

DEMO_BASE = (86, 120, 168)


def run_demo(outdir: str | Path = "output/demo") -> dict[str, Any]:
    out = Path(outdir)
    out.mkdir(parents=True, exist_ok=True)
    ws = build_demo_workspace()
    bundle = process_workspace(ws)
    h, w = ws.rgb.shape[:2]

    paths: dict[str, str] = {}

    p_scan = out / "01_彩扫原图_自带合成.png"
    save_png(ws.rgb, p_scan)
    paths["scan"] = str(p_scan)

    p_png = out / "02_透明底_导出.png"
    export_transparent_png(p_png, bundle.matte.out_rgb, bundle.final.alpha)
    paths["transparent_png"] = str(p_png)

    meta = workspace_meta(ws, bundle, p_png, extra={
        "note": "由 lineclean demo 流程生成；alpha 为软边覆盖度，非二值抠图。"})
    p_meta = out / "02_透明底_导出.meta.json"
    write_metadata(p_meta, meta)
    paths["metadata"] = str(p_meta)

    preview_checker = build_preview(ws.rgb, bundle.final.alpha, bundle.matte.out_rgb,
                                    base="checker", issues=None, show_markers=False)
    p_checker = out / "03_透明底棋盘预览.png"
    save_png(preview_checker, p_checker)
    paths["checker_preview"] = str(p_checker)

    preview_white = build_preview(ws.rgb, bundle.final.alpha, bundle.matte.out_rgb,
                                  base=(255, 255, 255), issues=None, show_markers=False)
    p_white = out / "04_白底合成预览.png"
    save_png(preview_white, p_white)
    paths["white_composite"] = str(p_white)

    preview_base_markers = build_preview(
        ws.rgb, bundle.final.alpha, bundle.matte.out_rgb,
        base=DEMO_BASE, issues=bundle.issues, show_markers=True)
    p_base = out / "05_纯色底板_可疑标记.png"
    save_png(preview_base_markers, p_base)
    paths["base_marker_preview"] = str(p_base)

    markers_on_scan = build_preview(
        ws.rgb, np.zeros_like(bundle.final.alpha), ws.rgb,
        base=ws.rgb, issues=bundle.issues, show_markers=True)
    # 上一步在“零 alpha + 源色”上合成等价于原图，再叠标记
    p_markers = out / "06_可疑像素_叠在彩扫上.png"
    save_png(markers_on_scan, p_markers)
    paths["markers_on_scan"] = str(p_markers)

    comparison = side_by_side(ws.rgb, preview_checker,
                              left_label="① 彩扫原图（黑线/淡线/灰边/色块/彩批）",
                              right_label="② 透明底 + 棋盘格（软边 alpha）")
    p_cmp = out / "07_并排对照_彩扫vs透明.png"
    save_png(comparison, p_cmp)
    paths["side_by_side"] = str(p_cmp)

    # 固定小样与像素读数
    sample_report = run_fixed_samples(out / "samples")
    paths["samples_dir"] = str(out / "samples")

    summary = {
        "outdir": str(out.resolve()),
        "image_size": [w, h],
        "paths": paths,
        "stats": meta["stats"],
        "samples": sample_report,
    }
    write_metadata(out / "demo_summary.json", summary)
    return summary


# ---------------------------------------------------------------------------
# 固定小样：白衬 / 彩衬 / 半透明细线 + 逐像素读数
# ---------------------------------------------------------------------------

def _sample_csv_rows(sample: FixedSample, alpha_est: np.ndarray,
                     exported_rgba: np.ndarray) -> list[dict[str, Any]]:
    h, w = sample.rgb.shape[:2]
    rows = []
    ea = exported_rgba[..., 3].astype(np.float32) / 255.0
    for y in range(h):
        for x in range(w):
            r, g, b = (int(v) for v in sample.rgb[y, x])
            or_, og, ob, oa = (int(v) for v in exported_rgba[y, x])
            rows.append({
                "sample": sample.key,
                "x": x,
                "y": y,
                "orig_r": r, "orig_g": g, "orig_b": b,
                "gt_alpha_used_to_make_scan": round(float(sample.alpha_gt[y, x]), 4),
                "estimated_alpha": round(float(alpha_est[y, x]), 4),
                "exported_alpha": round(float(ea[y, x]), 4),
                "exported_r": or_, "exported_g": og, "exported_b": ob,
            })
    return rows


def run_fixed_samples(outdir: str | Path = "output/samples") -> dict[str, Any]:
    out = Path(outdir)
    out.mkdir(parents=True, exist_ok=True)
    identity_params = CleanParams(gamma=1.0, knee=0.0, knee_width=0.09,
                                  color_protect=True, chroma_threshold=26.0)
    all_rows: list[dict[str, Any]] = []
    report: dict[str, Any] = {"samples": []}
    sheet_rows: list[np.ndarray] = []

    for sample in make_fixed_samples():
        refs = sample_refs(sample)
        matte = estimate_matte(sample.rgb, refs, identity_params)
        alpha = np.clip(matte.alpha, 0, 1).astype(np.float32)

        p_scan = out / f"{sample.key}_0_扫描原图.png"
        save_png(sample.rgb, p_scan)

        p_png = out / f"{sample.key}_1_实际透明.png"
        export_transparent_png(p_png, matte.out_rgb, alpha)
        exported = read_rgba(p_png)

        p_csv = out / f"{sample.key}_pixel_readout.csv"
        rows = _sample_csv_rows(sample, alpha, exported)
        write_readout_csv(p_csv, rows)
        all_rows.extend(rows)

        # 校验导出文件确实是同尺寸、带透明通道
        has_alpha, size, transp_frac = png_has_real_alpha(p_png)

        # 探针点读数（题目要求的“按像素读出”）
        probes_out = []
        for pr in sample.probes:
            x, y = int(pr["x"]), int(pr["y"])
            probes_out.append({
                "name": pr["name"],
                "x": x, "y": y,
                "gt_alpha": round(float(pr["gt_alpha"]), 4),
                "estimated_alpha": round(float(alpha[y, x]), 4),
                "exported_alpha": round(float(exported[y, x, 3]) / 255.0, 4),
                "orig_rgb": [int(v) for v in sample.rgb[y, x]],
                "exported_rgba": [int(v) for v in exported[y, x]],
            })

        # 误差统计：覆盖度真值 >0.1 的像素
        mask = sample.alpha_gt > 0.1
        mae = float(np.abs(alpha[mask] - sample.alpha_gt[mask]).mean()) if mask.any() else 0.0
        maxerr = float(np.abs(alpha[mask] - sample.alpha_gt[mask]).max()) if mask.any() else 0.0

        report["samples"].append({
            "key": sample.key,
            "title": sample.title,
            "size": [int(sample.rgb.shape[1]), int(sample.rgb.shape[0])],
            "transparent_png": str(p_png.resolve()),
            "readout_csv": str(p_csv.resolve()),
            "png_has_alpha": bool(has_alpha),
            "png_size": [int(size[0]), int(size[1])],
            "size_matches_original": bool(size == (sample.rgb.shape[1], sample.rgb.shape[0])),
            "transparent_fraction": round(transp_frac, 4),
            "alpha_mae_vs_gt": round(mae, 4),
            "alpha_max_abs_err_vs_gt": round(maxerr, 4),
            "probes": probes_out,
        })

        # 联系表行：原图 | 棋盘透明 | 白衬合成（小面板标签从简，完整信息见报告/CSV）
        checker = composite_over(exported, "checker")
        white = composite_over(exported, (255, 255, 255))
        row = side_by_side(sample.rgb, checker,
                           left_label=f"{sample.title}·原扫描",
                           right_label="导出透明·棋盘")
        # 把白底合成接在右侧
        white_bar = _labeled(white, "白底复核")
        gap = np.full((row.shape[0], 8, 3), (20, 20, 24), np.uint8)
        sheet_rows.append(np.concatenate([row, gap, white_bar], axis=1))

    write_readout_csv(out / "pixel_readout_all_samples.csv", all_rows)
    write_metadata(out / "samples_report.json", report)

    # 联系表纵向拼接（宽度对齐）
    width = max(r.shape[1] for r in sheet_rows)
    padded = []
    for r in sheet_rows:
        if r.shape[1] < width:
            pad = np.full((r.shape[0], width - r.shape[1], 3), (245, 245, 245), np.uint8)
            r = np.concatenate([r, pad], axis=1)
        padded.append(r)
    sheet_gap = np.full((10, width, 3), (255, 255, 255), np.uint8)
    sheet = padded[0]
    for r in padded[1:]:
        sheet = np.concatenate([sheet, sheet_gap, r], axis=0)
    save_png(sheet, out / "fixed_samples_contact_sheet.png")
    report["contact_sheet"] = str((out / "fixed_samples_contact_sheet.png").resolve())
    write_metadata(out / "samples_report.json", report)
    return report


def _labeled(image_rgb: np.ndarray, text: str) -> np.ndarray:
    from .compose import draw_label_bar
    return draw_label_bar(image_rgb, text)
