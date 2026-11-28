"""命令行入口。

用法：
    python -m symmetry_check gui <图片>            交互核对
    python -m symmetry_check check <图片> --out d  无界面估计+比较+导出
    python -m symmetry_check selftest --out d      合成图自检
"""

from __future__ import annotations

import argparse
import json
import os
import sys

from .axisfit import fit_axis
from .compare import compare
from .imaging import load_rgba
from .export import save_report
from .geometry import Axis


def cmd_gui(args) -> int:
    from .gui import main
    main(args.image)
    return 0


def cmd_check(args) -> int:
    img = load_rgba(args.image)
    fit = fit_axis(img, theta_range=args.theta_range)
    print(f"估计结论: {fit.verdict} — {fit.reason}")
    for i, c in enumerate(fit.candidates, 1):
        print(f"  候选 {i}: {c.as_dict()}")

    if args.theta is not None or args.offset is not None:
        theta = args.theta if args.theta is not None else (
            fit.best.axis.theta_deg if fit.best else 0.0)
        offset = args.offset if args.offset is not None else (
            fit.best.axis.offset if fit.best else 0.0)
        axis = Axis(theta, offset)
        print(f"使用手工指定轴: {axis.describe()}")
    elif fit.best is not None:
        axis = fit.best.axis
    else:
        print("没有可信候选轴，可用 --theta/--offset 手工指定后再比较")
        return 2

    res = compare(img, axis)
    v, why = res.symmetry_verdict()
    print(f"对称判定: {v.upper()} — {why}")
    print("比较指标:", json.dumps(res.metrics(), ensure_ascii=False, indent=2))

    os.makedirs(args.out, exist_ok=True)
    stem = os.path.splitext(os.path.basename(args.image))[0]
    prefix = os.path.join(args.out, stem)
    paths = save_report(
        img, res, prefix,
        extra={"fit_verdict": fit.verdict, "fit_reason": fit.reason,
               "candidates": [c.as_dict() for c in fit.candidates]})
    print("已导出:")
    for k, v in paths.items():
        print(f"  {k}: {v}")
    return 0


def cmd_selftest(args) -> int:
    from .selftest import run
    return 0 if run(args.out, angle=args.angle) else 1


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="symmetry_check",
        description="本地镜像对称轴核对：估轴、有效区域比较、缺块定位与导出")
    sub = p.add_subparsers(dest="cmd", required=True)

    g = sub.add_parser("gui", help="打开交互界面")
    g.add_argument("image")
    g.set_defaults(func=cmd_gui)

    c = sub.add_parser("check", help="无界面估计并比较一张图")
    c.add_argument("image")
    c.add_argument("--out", default="symmetry_out", help="导出目录")
    c.add_argument("--theta", type=float, default=None,
                   help="手工指定倾角（度，相对竖直轴）")
    c.add_argument("--offset", type=float, default=None,
                   help="手工指定法向偏移（像素）")
    c.add_argument("--theta-range", type=float, default=30.0)
    c.set_defaults(func=cmd_check)

    s = sub.add_parser("selftest", help="合成图自检（旋转/缺角/不对称/近空）")
    s.add_argument("--out", default="symmetry_selftest_out")
    s.add_argument("--angle", type=float, default=8.0)
    s.set_defaults(func=cmd_selftest)
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
