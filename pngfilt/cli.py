"""命令行入口。

子命令：
  inspect    查看源 PNG 逐行滤波器与还原像素，出诊断图和 CSV
  rewrite    用一种策略（固定滤波器 / adaptive / original）重写并验证
  benchmark  全部策略各写一份，同压缩级别比较落盘尺寸
  synth      生成竖条/横向缓变/随机纹理并跑完整对比
  demo       synth + 对每张图 inspect 的一键演示

约定：所有输出写到独立输出目录，输入文件只读、永不改动；
超出支持范围的图单独提示并以退出码 2 结束。
"""

from __future__ import annotations

import argparse
import os
import sys

from .png_io import UnsupportedPng, PngFormatError, read_png
from .analyze import print_row_table, reconstruct, export_csv
from .visualize import render_row_view
from .rewrite import STRATEGIES, rewrite, verify_roundtrip, benchmark, format_choice_counts
from .report import print_benchmark, CONTENT_HINT
from .synth import make_all


def _open_or_warn(path: str):
    """读图，范围外/损坏时打印单独提示并保留原文件，返回 None。"""
    try:
        return read_png(path)
    except UnsupportedPng as exc:
        print(f"[跳过] {path}：{exc}", file=sys.stderr)
        return None
    except PngFormatError as exc:
        print(f"[错误] {path}：{exc}；原文件未改动", file=sys.stderr)
        return None
    except FileNotFoundError:
        print(f"[错误] 找不到文件：{path}", file=sys.stderr)
        return None


def cmd_inspect(args) -> int:
    img = _open_or_warn(args.input)
    if img is None:
        return 2
    os.makedirs(args.out, exist_ok=True)
    rows = reconstruct(img)
    print_row_table(img, rows, max_rows=args.max_rows)
    base = os.path.splitext(os.path.basename(args.input))[0]
    csv_path = os.path.join(args.out, f"{base}.rows.csv")
    export_csv(csv_path, img, rows, dump_all_pixels=args.dump)
    view_path = os.path.join(args.out, f"{base}.rowview.png")
    render_row_view(img, view_path)
    print(f"\n逐行 CSV：{csv_path}")
    print(f"按行查看图：{view_path}")
    print(f"滤波器选择汇总：{format_choice_counts(img.filter_types())}")
    return 0


def cmd_rewrite(args) -> int:
    img = _open_or_warn(args.input)
    if img is None:
        return 2
    os.makedirs(args.out, exist_ok=True)
    base = os.path.splitext(os.path.basename(args.input))[0]
    out_path = os.path.join(args.out, f"{base}.{args.strategy}.z{args.level}.png")
    info = rewrite(img, args.strategy, out_path, level=args.level)
    verify = verify_roundtrip(img, out_path)
    src_size = os.path.getsize(img.source)
    print(f"策略：{args.strategy}（zlib level={args.level}）")
    print(f"逐行选择：{format_choice_counts(info['choices'])}")
    print(
        f"压缩前 {info['bytes_filtered']} 字节 → IDAT {info['bytes_compressed']} 字节"
        f" → 落盘 {info['file_size']} 字节（源文件 {src_size}，"
        f"{info['file_size'] / src_size * 100:.1f}%）"
    )
    for name, ok in verify["checks"]:
        print(f"  [{'OK' if ok else 'FAIL'}] {name}")
    for err in verify["errors"]:
        print(f"  [错误] {err}", file=sys.stderr)
    print(f"输出：{out_path}")
    print("像素一致检查：通过" if verify["ok"] else "像素一致检查：失败", file=sys.stderr if not verify["ok"] else sys.stdout)
    return 0 if verify["ok"] else 1


def cmd_benchmark(args) -> int:
    img = _open_or_warn(args.input)
    if img is None:
        return 2
    base = os.path.splitext(os.path.basename(args.input))[0]
    out_dir = os.path.join(args.out, f"{base}.benchmark")
    reports = benchmark(img, out_dir, base, level=args.level)
    print_benchmark(img, reports, content_hint=args.hint)
    failed = [r["strategy"] for r in reports if not r["verify"]["ok"]]
    if failed:
        print(f"[错误] 以下策略回读验证失败：{failed}", file=sys.stderr)
        return 1
    print(f"全部文件与逐行 CSV 见目录：{out_dir}")
    return 0


def cmd_synth(args) -> int:
    images_dir = os.path.join(args.out, "images")
    paths = make_all(images_dir, level=args.level)
    rc = 0
    for name, path in paths.items():
        img = _open_or_warn(path)
        if img is None:
            rc = 2
            continue
        base = os.path.splitext(os.path.basename(path))[0]
        bench_dir = os.path.join(args.out, "benchmark", base)
        reports = benchmark(img, bench_dir, base, level=args.level)
        print_benchmark(img, reports, content_hint=CONTENT_HINT[name])
        # 每张合成图也出一份逐行视图与 CSV
        rows = reconstruct(img)
        export_csv(os.path.join(bench_dir, f"{base}.rows.csv"), img, rows)
        render_row_view(img, os.path.join(bench_dir, f"{base}.rowview.png"))
        if any(not r["verify"]["ok"] for r in reports):
            rc = 1
    print(f"合成图目录：{images_dir}")
    return rc


def cmd_demo(args) -> int:
    # demo = synth 全流程（inspect 产物已包含在每个 benchmark 目录里）
    return cmd_synth(args)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m pngfilt",
        description="查看并重写 PNG 逐行滤波器（仅支持非隔行 8 位灰度/RGB）",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_inspect = sub.add_parser("inspect", help="逐行查看滤波器与还原像素")
    p_inspect.add_argument("input")
    p_inspect.add_argument("--out", default="pngfilt_out", help="输出目录")
    p_inspect.add_argument("--max-rows", type=int, default=20, help="终端表格最多显示行数")
    p_inspect.add_argument("--dump", action="store_true", help="CSV 导出全部像素（默认只导前 12 个/行）")
    p_inspect.set_defaults(func=cmd_inspect)

    p_rw = sub.add_parser("rewrite", help="按一种策略重写并做像素一致验证")
    p_rw.add_argument("input")
    p_rw.add_argument("--strategy", choices=sorted(STRATEGIES), default="adaptive")
    p_rw.add_argument("--level", type=int, default=6, choices=list(range(0, 10)),
                      help="deflate 压缩级别，所有对比文件共用")
    p_rw.add_argument("--out", default="pngfilt_out")
    p_rw.set_defaults(func=cmd_rewrite)

    p_bm = sub.add_parser("benchmark", help="全部策略同级别对比落盘尺寸")
    p_bm.add_argument("input")
    p_bm.add_argument("--level", type=int, default=6, choices=list(range(0, 10)))
    p_bm.add_argument("--out", default="pngfilt_out")
    p_bm.add_argument("--hint", default=None, help="可选的内容特征说明文字")
    p_bm.set_defaults(func=cmd_benchmark)

    p_syn = sub.add_parser("synth", help="生成三种合成图并跑完整对比")
    p_syn.add_argument("--out", default="pngfilt_out")
    p_syn.add_argument("--level", type=int, default=6, choices=list(range(0, 10)))
    p_syn.set_defaults(func=cmd_synth)

    p_demo = sub.add_parser("demo", help="等价于 synth（含逐行视图与 CSV）")
    p_demo.add_argument("--out", default="pngfilt_out")
    p_demo.add_argument("--level", type=int, default=6, choices=list(range(0, 10)))
    p_demo.set_defaults(func=cmd_demo)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
