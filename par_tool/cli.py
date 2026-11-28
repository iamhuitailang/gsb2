"""命令行入口:

  python -m par_tool.cli probe <video>
  python -m par_tool.cli preview <video> --frame 0 --marker 80,60 -o preview.png
  python -m par_tool.cli normalize <video> -o square.mp4
  python -m par_tool.cli verify <square.mp4> [--expect-w W --expect-h H]
  python -m par_tool.cli runall --workdir work [--report report.html]
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from .geometry import plan_normalize
from .normalize import normalize
from .preview import make_preview
from .probe import format_report, probe
from .verify import VerifyReport, verify_output


def _cmd_probe(args: argparse.Namespace) -> None:
    info = probe(args.video)
    print(format_report(info))
    plan = plan_normalize(info["geometry"])
    print("\n[规范化取整方案]")
    print(plan.explain())


def _cmd_preview(args: argparse.Namespace) -> None:
    info = probe(args.video)
    marker = tuple(float(v) for v in args.marker.split(",")) if args.marker else None
    out = make_preview(args.video, info["geometry"], args.output, args.frame, marker)
    print(f"预览已写出: {out}")


def _cmd_normalize(args: argparse.Namespace) -> None:
    info = probe(args.video)
    plan = normalize(args.video, args.output)
    print(format_report(info))
    print("\n[规范化取整依据]")
    print(plan.explain())
    print(f"\n方形像素成片: {args.output}")


def _cmd_verify(args: argparse.Namespace) -> None:
    info = probe(args.video)
    # 独立核对模式下没有源规格, 用输出自身构造一个最小 plan 做尺寸/SAR 检查。
    plan = plan_normalize(info["geometry"])
    plan.out_width, plan.out_height = info["geometry"].width, info["geometry"].height
    rep: VerifyReport = verify_output(args.video, plan)
    for c in rep.checks:
        flag = "PASS" if c.ok else "FAIL"
        print(f"[{flag}] {c.name}: {c.detail}")
    print(f"\n总体: {'PASS' if rep.passed else 'FAIL'}")
    if args.json:
        Path(args.json).write_text(json.dumps(rep.to_dict(), ensure_ascii=False, indent=2), encoding="utf-8")
    raise SystemExit(0 if rep.passed else 1)


def _cmd_runall(args: argparse.Namespace) -> None:
    from .run_all import run_all

    summary = run_all(Path(args.workdir), Path(args.report) if args.report else None)
    print(summary)


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="像素宽高比(PAR)核对与规范化工具")
    sub = p.add_subparsers(dest="cmd", required=True)

    sp = sub.add_parser("probe", help="探测像素尺寸/SAR/显示尺寸/默认值")
    sp.add_argument("video")
    sp.set_defaults(func=_cmd_probe)

    sp = sub.add_parser("preview", help="原像素 vs 显示比例双栏预览")
    sp.add_argument("video")
    sp.add_argument("-o", "--output", default="preview.png")
    sp.add_argument("--frame", type=int, default=0)
    sp.add_argument("--marker", help="显示坐标系中的定位点, 形如 80,60")
    sp.set_defaults(func=_cmd_preview)

    sp = sub.add_parser("normalize", help="导出方形像素视频(全画面、偶数尺寸)")
    sp.add_argument("video")
    sp.add_argument("-o", "--output", required=True)
    sp.set_defaults(func=_cmd_normalize)

    sp = sub.add_parser("verify", help="回读成片核对尺寸/SAR/帧数/圆度/边标")
    sp.add_argument("video")
    sp.add_argument("--json", help="把核对结果写成 JSON")
    sp.set_defaults(func=_cmd_verify)

    sp = sub.add_parser("runall", help="生成 6 条样片并跑完整流程")
    sp.add_argument("--workdir", default="work")
    sp.add_argument("--report", default=None)
    sp.set_defaults(func=_cmd_runall)
    return p


def main(argv: list[str] | None = None) -> None:
    args = build_parser().parse_args(argv)
    args.func(args)


if __name__ == "__main__":
    main()
