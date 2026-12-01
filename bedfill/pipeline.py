"""端到端编排: 生成样例 -> 跑三份规格 -> 导出逐样本对照 CSV -> 校验。"""
from __future__ import annotations

from pathlib import Path

from .filler import build_fill
from .report import write_artifacts, write_gap_compare_csv
from .synth import generate_demo
from .verify import verify_demo


def fill_spec_file(spec_path: str | Path, out_wav: str | Path | None = None,
                   *, write_clips: bool = True) -> dict[str, Path]:
    """跑一份规格并写出全部产物, 返回产物路径字典。"""
    spec_path = Path(spec_path)
    outcome = build_fill(spec_path)
    target = outcome.spec.output_path(out_wav)
    return write_artifacts(outcome, target, write_clips=write_clips)


def run_demo(out_dir: str | Path = "artifacts/demo") -> dict:
    """生成整套演示素材并完成全部补缝与校验, 返回 verify 报告。"""
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    manifest = generate_demo(out)

    for spec_name in (
        manifest["files"]["demo_spec"],
        manifest["files"]["first_only_spec"],
        manifest["files"]["close_gap_spec"],
    ):
        fill_spec_file(out / spec_name)

    # 需求 6 的逐样本对照 CSV + 48 帧放大图。
    cg = manifest["close_gap"]
    from .wavio import read_wav_int16
    from .plot import write_gap_zoom_png

    _, cg_src_x = read_wav_int16(out / cg["file"])
    _, cg_out_x = read_wav_int16(out / cg["output"])
    g0, g1 = cg["protected_gap"]
    write_gap_compare_csv(out / "close_gap_gap_compare.csv",
                          cg_src_x, cg_out_x, g0, g1)
    write_gap_zoom_png(out / "close_gap_gap48_compare.png",
                       cg_src_x, cg_out_x, g0, g1, sr=manifest["sample_rate"])

    return verify_demo(out)
