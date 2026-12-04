"""命令行批量导出：不开浏览器，直接生成标记版/干净版 PNG 和疑点 JSON。

示例：
  python -m seam_checker.cli_export --builtin folded --out-dir out
  python -m seam_checker.cli_export --png my_tile.png --cols 4 --rows 2 \
      --color-limit 70 --out-dir out
  python -m seam_checker.cli_export --builtin dots --transparent \
      --noisy-edges --contrast
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

from . import analysis as an
from . import markup
from . import patterns
from .geometry import compose_grid
from .patterns import BUILTINS


def build_source(args):
    if args.png:
        src = patterns.load_png(args.png)
        name = Path(args.png).name
    else:
        key = args.builtin
        if key not in BUILTINS:
            raise SystemExit(f"未知内置纹样: {key}，可选 {list(BUILTINS)}")
        if key == "dots":
            src = patterns.dots(args.size, transparent=args.transparent,
                                noisy_edges=args.noisy_edges)
        elif key == "folded":
            src = patterns.folded_diagonal(args.size,
                                           transparent=args.transparent)
        elif key == "diagonal":
            src = patterns.diagonal(args.size,
                                    transparent=args.transparent)
        else:
            src = patterns.interlace(args.size,
                                     transparent=args.transparent)
        name = key
    return src, name


def export_one(src, name, args, out_dir: Path):
    n = args.cols * args.rows
    if not 4 <= n <= 9:
        raise SystemExit("平铺块数需在 4 至 9 之间")
    tiles = [src.copy() for _ in range(n)]
    h, w = src.shape[:2]
    metas = [{"rot": 0, "flip_h": False, "src_h": h, "src_w": w}
             for _ in tiles]
    canvas = compose_grid(tiles, args.cols, args.rows)
    report = an.analyze(
        tiles, args.cols, args.rows, metas,
        color_limit=args.color_limit, angle_limit=args.angle_limit,
        alpha_limit=args.alpha_limit, long_min=args.long_min)
    marked = markup.render_marked(
        canvas, report, args.cols, args.rows,
        show_color=not args.hide_color,
        show_orientation=not args.hide_orientation,
        show_limited=not args.hide_limited)
    clean = markup.render_clean(canvas)
    stem = f"{name}_{args.cols}x{args.rows}"
    marked_path = out_dir / f"{stem}_marked.png"
    clean_path = out_dir / f"{stem}_clean.png"
    report_path = out_dir / f"{stem}_report.json"
    marked.save(marked_path)
    clean.save(clean_path)
    report_path.write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[导出] {marked_path}")
    print(f"[导出] {clean_path}")
    print(f"[导出] {report_path}")
    print(f"  汇总: {report['summary']}")
    return report


def export_contrast(args, out_dir: Path):
    """折向斜线 vs 正确平铺斜线的对照页。"""
    for key, maker in (("folded", patterns.folded_diagonal),
                       ("diagonal", patterns.diagonal)):
        src = maker(args.size)
        tiles = [src.copy() for _ in range(9)]
        h, w = src.shape[:2]
        metas = [{"rot": 0, "flip_h": False, "src_h": h, "src_w": w}
                 for _ in tiles]
        canvas = compose_grid(tiles, 3, 3)
        report = an.analyze(tiles, 3, 3, metas,
                            color_limit=args.color_limit,
                            angle_limit=args.angle_limit)
        out = out_dir / f"contrast_{key}_marked.png"
        markup.render_marked(canvas, report, 3, 3).save(out)
        print(f"[对照] {out}  走向疑点 "
              f"{report['summary']['orientation_flags']} 处")


def main(argv=None):
    ap = argparse.ArgumentParser(description="无缝纹样拼接检查 · 命令行导出")
    ap.add_argument("--png", help="本地 PNG 瓦片路径")
    ap.add_argument("--builtin", default="folded",
                    choices=list(BUILTINS), help="内置纹样（无 --png 时用）")
    ap.add_argument("--size", type=int, default=96)
    ap.add_argument("--transparent", action="store_true")
    ap.add_argument("--noisy-edges", action="store_true",
                    help="细点纹样在切边撒单个毛点")
    ap.add_argument("--cols", type=int, default=3)
    ap.add_argument("--rows", type=int, default=3)
    ap.add_argument("--color-limit", dest="color_limit", type=float,
                    default=60)
    ap.add_argument("--angle-limit", dest="angle_limit", type=float,
                    default=25)
    ap.add_argument("--alpha-limit", dest="alpha_limit", type=int,
                    default=16)
    ap.add_argument("--long-min", dest="long_min", type=int, default=6)
    ap.add_argument("--hide-color", action="store_true")
    ap.add_argument("--hide-orientation", action="store_true")
    ap.add_argument("--hide-limited", action="store_true")
    ap.add_argument("--contrast", action="store_true",
                    help="额外导出折向 vs 正确平铺对照图")
    ap.add_argument("--out-dir", default="sample_output",
                    help="输出目录（默认 sample_output）")
    args = ap.parse_args(argv)

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    src, name = build_source(args)
    export_one(src, name, args, out_dir)
    if args.contrast:
        export_contrast(args, out_dir)


if __name__ == "__main__":
    main()
