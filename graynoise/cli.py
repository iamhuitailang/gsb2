"""命令行入口。

子命令:
  synth    生成两组已知规律的合成带噪灰阶板(固定随机种子)
  analyze  按配置文件对真实图组做一次分析, 结果写入全新运行目录
  verify   生成合成数据 -> 分析 -> 与真值核对方向和拟合偏差, 打印自检结论
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np

from .config import AnalysisConfig
from .pipeline import run_analysis
from .synth import DEFAULT_SPEC, build_synthetic_dataset


def _cmd_synth(args: argparse.Namespace) -> int:
    result = build_synthetic_dataset(args.out, DEFAULT_SPEC)
    print(f"已生成合成数据: {args.out}")
    print(f"  组 A: {result['dir_a']}")
    print(f"  组 B: {result['dir_b']}")
    print(f"  配置: {args.out}/synth_config.json")
    print(f"  真值: {args.out}/synth_truth.json")
    return 0


def _cmd_analyze(args: argparse.Namespace) -> int:
    config = AnalysisConfig.load(args.config)
    result = run_analysis(config)
    run_dir = result["run_dir"]
    print(f"分析完成, 运行目录: {run_dir}")
    for name, gr in result["groups"].items():
        fit = gr["fit"]
        if fit is None:
            print(f"  [{name}] 可信块不足, 无法拟合")
            continue
        print(
            f"  [{name}] 暗部底噪 σ0={fit.floor_std:.2f} 灰度级, "
            f"亮部斜率={fit.slope:.5f}, R²={fit.r_squared:.4f}, "
            f"拟合块数={fit.n_patches}, 残差RMS={fit.residual_rms_std:.2f}"
        )
        flagged = [r["frame"] for r in gr["shift_report"]["records"] if r["shift_flag"]]
        if flagged:
            print(f"    位移超限帧: {flagged}")
        bad = [s.patch for s in gr["summaries"] if not s.trusted]
        if bad:
            print(f"    不可信灰块: {bad}")
    return 0


def _cmd_verify(args: argparse.Namespace) -> int:
    synth_dir = Path(args.synthetic_dir)
    synth = build_synthetic_dataset(synth_dir, DEFAULT_SPEC)
    config = synth["config"]
    truth = synth["truth"]
    result = run_analysis(config)

    checks: list[dict] = []
    for name, key in (("A_细颗粒", "A_细颗粒"), ("B_亮部噪", "B_亮部噪")):
        gr = result["groups"][name]
        fit = gr["fit"]
        true_floor = float(truth["floor_std"])
        true_slope = float(truth["slopes"][key])
        check = {
            "group": name,
            "true_floor_std": true_floor,
            "est_floor_std": None if fit is None else round(fit.floor_std, 3),
            "floor_abs_err": None if fit is None else round(abs(fit.floor_std - true_floor), 3),
            "true_slope": true_slope,
            "est_slope": None if fit is None else round(fit.slope, 6),
            "slope_rel_err_pct": None if fit is None else round(
                100.0 * abs(fit.slope - true_slope) / true_slope, 2
            ),
            "r_squared": None if fit is None else round(fit.r_squared, 5),
        }
        checks.append(check)

    # 方向核对: B 的估计斜率必须显著大于 A
    fits = {n: g["fit"] for n, g in result["groups"].items()}
    direction_ok = (
        fits["A_细颗粒"] is not None
        and fits["B_亮部噪"] is not None
        and fits["B_亮部噪"].slope > fits["A_细颗粒"].slope
    )
    # 底噪核对: 两组底噪估计应接近同一真值
    floor_ok = all(c["floor_abs_err"] is not None and c["floor_abs_err"] < 6.0 for c in checks)
    # 斜率核对: 相对误差不超过 15%(小量斜率估计受有限样本影响)
    slope_ok = all(c["slope_rel_err_pct"] is not None and c["slope_rel_err_pct"] < 15.0 for c in checks)

    # 质检核对: 组 B 第 7 帧位移 1px 必须被抓到; 最亮块必须被标不可信
    shift_records = result["groups"]["B_亮部噪"]["shift_report"]["records"]
    caught_shift = [r for r in shift_records if r["shift_flag"]]
    shift_ok = any(r["frame"] == "frame_06.png" and abs(r["dx"] - 1.0) < 0.35 for r in caught_shift)
    sat_ok = any(
        not s.trusted and s.patch == truth["near_saturated_patch"]
        for s in result["groups"]["B_亮部噪"]["summaries"]
    )

    report = {
        "run_dir": str(result["run_dir"]),
        "fit_checks": checks,
        "direction_ok": direction_ok,
        "floor_ok": floor_ok,
        "slope_ok": slope_ok,
        "shift_detection_ok": shift_ok,
        "saturation_detection_ok": sat_ok,
        "caught_shift_frames": [r["frame"] for r in caught_shift],
        "all_passed": all([direction_ok, floor_ok, slope_ok, shift_ok, sat_ok]),
    }
    out_path = result["run_dir"] / "verify_report.json"
    out_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    print("=" * 64)
    print("合成数据自检报告")
    print("=" * 64)
    for c in checks:
        print(
            f"[{c['group']}] 底噪 真值={c['true_floor_std']:.1f} "
            f"估计={c['est_floor_std']} (误差 {c['floor_abs_err']}); "
            f"斜率 真值={c['true_slope']:.4f} 估计={c['est_slope']} "
            f"(相对误差 {c['slope_rel_err_pct']}%); R²={c['r_squared']}"
        )
    print(f"变化方向(B 比 A 亮部更噪): {'通过' if direction_ok else '失败'}")
    print(f"暗部底噪估计: {'通过' if floor_ok else '失败'}")
    print(f"亮部斜率估计: {'通过' if slope_ok else '失败'}")
    print(f"1px 位移检出: {'通过' if shift_ok else '失败'} "
          f"(命中帧 {[r['frame'] for r in caught_shift]})")
    print(f"饱和块检出:   {'通过' if sat_ok else '失败'} "
          f"({truth['near_saturated_patch']})")
    print(f"详细报告: {out_path}")
    return 0 if report["all_passed"] else 1


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="graynoise",
        description="灰阶板跨帧噪声对照分析工具(本机读数)",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_synth = sub.add_parser("synth", help="生成两组已知规律的合成带噪灰阶板")
    p_synth.add_argument("--out", required=True, help="合成数据输出目录(须不存在或为空)")
    p_synth.set_defaults(func=_cmd_synth)

    p_analyze = sub.add_parser("analyze", help="按配置文件分析真实图组")
    p_analyze.add_argument("--config", required=True, help="分析配置 JSON")
    p_analyze.set_defaults(func=_cmd_analyze)

    p_verify = sub.add_parser("verify", help="合成数据端到端自检")
    p_verify.add_argument("--synthetic-dir", required=True, help="合成数据目录(须不存在)")
    p_verify.set_defaults(func=_cmd_verify)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
