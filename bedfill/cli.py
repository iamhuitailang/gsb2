"""bedfill 命令行入口。

子命令:
  generate  只生成演示素材和规格
  fill      按一份规格补缝, 输出 wav + usage/diff 报告 + 试听片段
  verify    校验演示目录 (六条需求的自动化检查)
  demo      一键: 生成 -> 补三份规格 -> 逐样本 CSV -> 校验
  listen    打印/播放某个区域的补前/补后/零填片段 (macOS 用 afplay)
"""
from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path

from .pipeline import fill_spec_file, run_demo
from .verify import verify_demo


def _print_report(report: dict) -> None:
    for c in report["checks"]:
        mark = "✅" if c["ok"] else "❌"
        print(f"{mark} [{c['id']}] {c['name']}")
        if c["detail"]:
            print(f"     {c['detail']}")
    print()
    if report["ok"]:
        print(f"全部 {len(report['checks'])} 项检查通过 ✅  报告: {Path(report['directory']) / 'verify_report.json'}")
    else:
        failed = [c["id"] for c in report["checks"] if not c["ok"]]
        print(f"有 {len(failed)} 项检查失败 ❌: {failed}")


def _cmd_generate(args: argparse.Namespace) -> int:
    from .synth import generate_demo

    m = generate_demo(args.out)
    print(f"已生成演示素材到 {Path(args.out).resolve()}")
    print(f"  主录音 {m['main']['frames']} 帧 @ {m['sample_rate']}Hz")
    for s in m["main"]["speeches"]:
        print(f"  {s['id']} 替换区 {s['replace_region']}")
    cg = m["close_gap"]
    print(f"  近距对照保护间隔 {cg['protected_gap']} "
          f"({cg['protected_gap_samples']} 帧)")
    return 0


def _cmd_fill(args: argparse.Namespace) -> int:
    paths = fill_spec_file(args.spec, out_wav=args.out, write_clips=not args.no_clips)
    print("补缝完成, 产物:")
    for key, p in paths.items():
        print(f"  {key:10s} {Path(p).resolve()}")
    return 0


def _cmd_verify(args: argparse.Namespace) -> int:
    report = verify_demo(args.dir)
    _print_report(report)
    return 0 if report["ok"] else 1


def _cmd_demo(args: argparse.Namespace) -> int:
    report = run_demo(args.out)
    _print_report(report)
    return 0 if report["ok"] else 1


def _cmd_listen(args: argparse.Namespace) -> int:
    spec_path = Path(args.spec).resolve()
    import json

    spec = json.loads(spec_path.read_text(encoding="utf-8"))
    out_name = args.out or spec.get("output") or f"{spec_path.stem}_filled.wav"
    out_stem = Path(out_name).stem
    clips_dir = spec_path.parent / "audition" / out_stem
    region = args.region
    wanted = {
        "before": f"{region}__*__before.wav",
        "after": f"{region}__*__after.wav",
        "zero": f"{region}__*__zerofill.wav",
        "all": f"{region}__*__*.wav",
    }[args.which]

    files = sorted(clips_dir.glob(wanted))
    if not files:
        print(f"没找到试听片段 (目录 {clips_dir}, 模式 {wanted})。")
        print("请先运行: python -m bedfill.cli fill --spec "
              f"{spec_path}")
        return 2

    print("试听片段:")
    for f in files:
        print(f"  {f.resolve()}")
    if args.play:
        # 按 before -> after -> zero 的顺序播放; afplay 是 macOS 自带播放器。
        order = {"before": 0, "after": 1, "zero": 2}
        files.sort(key=lambda f: order.get(
            "before" if "before" in f.name else
            "after" if "after" in f.name else "zero", 9))
        for f in files:
            print(f"▶ 播放 {f.name}")
            subprocess.run(["afplay", str(f)], check=False)
    else:
        print("\n加 --play 可依次用 afplay 播放 (先补前, 再补后, 最后零填对照)。")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="bedfill",
        description="本地双声道 WAV 底声补缝试验: 指定替换话音区与底声参考, "
                    "按样本数精确补底, 产出报告与校验。",
    )
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_gen = sub.add_parser("generate", help="生成自带双声道样例素材与规格")
    p_gen.add_argument("--out", default="artifacts/demo", help="输出目录")
    p_gen.set_defaults(func=_cmd_generate)

    p_fill = sub.add_parser("fill", help="按规格补缝并写出产物")
    p_fill.add_argument("--spec", required=True, help="规格 JSON 路径")
    p_fill.add_argument("--out", default=None, help="输出 wav 路径 (默认取规格 output)")
    p_fill.add_argument("--no-clips", action="store_true", help="不导出试听片段")
    p_fill.set_defaults(func=_cmd_fill)

    p_verify = sub.add_parser("verify", help="校验演示目录的六条需求")
    p_verify.add_argument("--dir", default="artifacts/demo", help="演示目录")
    p_verify.set_defaults(func=_cmd_verify)

    p_demo = sub.add_parser("demo", help="一键生成+补缝+校验")
    p_demo.add_argument("--out", default="artifacts/demo", help="工作目录")
    p_demo.set_defaults(func=_cmd_demo)

    p_listen = sub.add_parser("listen", help="列出/播放某区域的补前补后片段")
    p_listen.add_argument("--spec", required=True, help="规格 JSON 路径")
    p_listen.add_argument("--region", required=True, help="区域 id, 如 speech_1")
    p_listen.add_argument("--out", default=None, help="覆盖规格里的 output 名")
    p_listen.add_argument("--which", choices=["before", "after", "zero", "all"],
                          default="all", help="听哪一段")
    p_listen.add_argument("--play", action="store_true", help="用 afplay 顺序播放")
    p_listen.set_defaults(func=_cmd_listen)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return args.func(args)
    except Exception as e:  #  CLI 顶层把业务错误打成清晰信息
        print(f"错误: {type(e).__name__}: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
