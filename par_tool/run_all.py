"""一键全流程: 生成样片 -> 探测 -> 双栏预览 -> 规范化 -> 成片回读核对 -> HTML 报告。"""

from __future__ import annotations

import json
from dataclasses import asdict
from pathlib import Path

from .detect import analyze_clip
from .frames import extract_all_frames
from .geometry import plan_normalize
from .normalize import normalize
from .preview import make_preview
from .probe import format_report, probe
from .render import DEFAULT_SPECS, SampleSpec, render_sample
from .report import build_report
from .verify import verify_output


def run_all(workdir: Path, report_path: Path | None = None) -> str:
    workdir = Path(workdir)
    samples_dir = workdir / "samples"
    normalized_dir = workdir / "normalized"
    preview_dir = workdir / "previews"
    for d in (samples_dir, normalized_dir, preview_dir):
        d.mkdir(parents=True, exist_ok=True)

    results: list[dict] = []
    all_pass = True

    for spec in DEFAULT_SPECS:
        tag = "marked" if spec.marked else "unmarked"
        print(f"\n=== {spec.name} ({tag}) ===")
        src = samples_dir / f"{spec.name}.mp4"
        dst = normalized_dir / f"{spec.name}_square.mp4"
        preview_png = preview_dir / f"{spec.name}_preview.png"

        # 1) 生成样片
        render_sample(spec, src)

        # 2) 探测
        info = probe(src)
        probe_text = format_report(info)
        print(probe_text)

        # 3) 双栏预览: 定位点选圆内一点(显示坐标), 可看到转换前后落点横向偏移
        art_w, art_h = spec.artwork_size
        marker = (art_w * 0.30, art_h * 0.30)
        make_preview(src, info["geometry"], preview_png, frame_index=0, marker_display=marker)

        # 4) 规范化
        plan = normalize(src, dst)
        print("\n" + plan.explain())

        # 5) 源片自身也做一次检测: 记录存储帧中的椭圆度/网格比例, 作为无标记样片对照
        src_frames = extract_all_frames(src, spec.storage_width, spec.storage_height)
        src_det = analyze_clip(src_frames)
        src_circle_ratio = src_det["circle_first"]["bbox_ratio"]
        src_grid_ratio = src_det["grid"]["cell_ratio"] if src_det["grid"]["found"] else None

        # 6) 成片回读核对(独立 ffprobe + 全帧解码)
        rep = verify_output(
            dst,
            plan,
            spec=spec,
            src_frame_count=spec.frame_count,
            source_circle_bbox_ratio=src_circle_ratio,
            source_grid_ratio=src_grid_ratio,
        )
        for c in rep.checks:
            print(f"  [{'PASS' if c.ok else 'FAIL'}] {c.name}: {c.detail}")
        all_pass &= rep.passed

        results.append(
            {
                "name": spec.name,
                "spec": asdict(spec),
                "src": str(src),
                "dst": str(dst),
                "probe": {
                    "sar_raw": info["sar_raw"],
                    "frame_count": info["frame_count"],
                    "geometry": {
                        "width": info["geometry"].width,
                        "height": info["geometry"].height,
                        "sar": str(info["geometry"].sar),
                        "sar_source": info["geometry"].sar_source,
                        "display_width_exact": info["geometry"].display_width_exact,
                    },
                },
                "probe_text": probe_text,
                "plan": asdict(plan) | {"src": None, "explain": plan.explain()},
                "source_storage_circle_bbox_ratio": src_det["circle_first"]["bbox_ratio"],
                "output_circle_bbox_ratio": None,  # 从 verify 明细里也能看, 这里另留一份汇总
                "preview_rel": str(preview_png.relative_to(workdir)),
                "verify": rep.to_dict(),
            }
        )
        results[-1]["output_circle_bbox_ratio"] = next(
            (
                c["detail"]
                for c in rep.to_dict()["checks"]
                if c["name"].startswith("首帧") and "包围盒比" in c["name"]
            ),
            "n/a",
        )

    # JSON + HTML
    (workdir / "results.json").write_text(
        json.dumps(results, ensure_ascii=False, indent=2, default=str), encoding="utf-8"
    )
    if report_path is None:
        report_path = workdir / "report.html"
    build_report(results, report_path)

    total = sum(len(r["verify"]["checks"]) for r in results)
    passed = sum(1 for r in results for c in r["verify"]["checks"] if c["ok"])
    summary = (
        f"\n全部完成: {len(results)} 条样片, 核对 {passed}/{total} 通过, "
        f"报告 {report_path}, 明细 {workdir / 'results.json'}"
    )
    return summary + ("" if all_pass else "\n注意: 存在失败核对项!")
