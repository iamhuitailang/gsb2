"""命令行入口：

    python -m lineclean demo [--out output/demo]      # 生成自带合成图并跑完整流程
    python -m lineclean samples [--out output/samples]# 只生成三个固定小样+逐像素读数
    python -m lineclean process IMAGE [--out DIR]     # 处理任意普通小尺寸图片
    python -m lineclean gui                           # 启动 Tkinter 本机界面
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

from .core import CleanParams, refs_from_suggestion, suggest_references
from .export import export_transparent_png, write_metadata
from .pipeline import process_workspace, run_demo, run_fixed_samples, workspace_meta
from .synthetic import Workspace, save_png


def _cmd_demo(args: argparse.Namespace) -> int:
    summary = run_demo(args.out)
    stats = summary["stats"]
    print("=== lineclean 自带合成图流程完成 ===")
    print(f"输出目录: {summary['outdir']}")
    for key, path in summary["paths"].items():
        print(f"  - {key}: {path}")
    print("统计:", json.dumps(stats, ensure_ascii=False))
    print("固定小样误差:")
    for s in summary["samples"]["samples"]:
        print(f"  - {s['key']:12s} alpha MAE={s['alpha_mae_vs_gt']:.4f} "
              f"max={s['alpha_max_abs_err_vs_gt']:.4f} "
              f"透明PNG={s['png_size']} alpha真实={s['png_has_alpha']}")
    return 0


def _cmd_samples(args: argparse.Namespace) -> int:
    report = run_fixed_samples(args.out)
    print("=== 固定小样与像素读数完成 ===")
    print(f"输出目录: {Path(args.out).resolve()}")
    for s in report["samples"]:
        print(f"  [{s['title']}] {s['size']} MAE={s['alpha_mae_vs_gt']:.4f}")
        for p in s["probes"]:
            print(f"    {p['name']:14s} @({p['x']},{p['y']}) "
                  f"原RGB={p['orig_rgb']} 真值α={p['gt_alpha']:.3f} "
                  f"估计α={p['estimated_alpha']:.3f} 导出α={p['exported_alpha']:.3f} "
                  f"导出RGBA={p['exported_rgba']}")
    print(f"联系表: {report['contact_sheet']}")
    return 0


def _cmd_process(args: argparse.Namespace) -> int:
    src = Path(args.image)
    rgb = np.asarray(Image.open(src).convert("RGB"))
    suggestions = suggest_references(rgb)
    refs = refs_from_suggestion(rgb, suggestions)
    ws = Workspace(name=src.name, rgb=rgb, refs=refs, rules=[],
                   params=CleanParams(), policy="keep_wins",
                   source_path=str(src.resolve()))
    bundle = process_workspace(ws)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    stem = src.stem
    p_png = out / f"{stem}_transparent.png"
    export_transparent_png(p_png, bundle.matte.out_rgb, bundle.final.alpha)
    meta = workspace_meta(ws, bundle, p_png)
    write_metadata(out / f"{stem}_transparent.meta.json", meta)
    p_preview = out / f"{stem}_preview.png"
    from .compose import build_preview
    save_png(build_preview(rgb, bundle.final.alpha, bundle.matte.out_rgb,
                           base=(86, 120, 168), issues=bundle.issues), p_preview)
    print(f"已导出: {p_png}")
    print(f"元数据: {out / (stem + '_transparent.meta.json')}")
    print(json.dumps(meta["stats"], ensure_ascii=False))
    return 0


def _cmd_gui(args: argparse.Namespace) -> int:
    from .app import launch
    launch()
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="lineclean",
        description="扫描线稿软抠图 / 去灰边本机工具（参考点 + 选区规则 + 可疑标记）")
    sub = parser.add_subparsers(dest="command")

    p_demo = sub.add_parser("demo", help="生成自带合成图并跑完整演示流程")
    p_demo.add_argument("--out", default="output/demo", help="输出目录")
    p_demo.set_defaults(func=_cmd_demo)

    p_samples = sub.add_parser("samples", help="生成白衬/彩衬/半透明细线小样与逐像素读数")
    p_samples.add_argument("--out", default="output/samples", help="输出目录")
    p_samples.set_defaults(func=_cmd_samples)

    p_proc = sub.add_parser("process", help="处理一张普通图片")
    p_proc.add_argument("image", help="输入图片路径（png/jpg/…）")
    p_proc.add_argument("--out", default="output/process", help="输出目录")
    p_proc.set_defaults(func=_cmd_process)

    p_gui = sub.add_parser("gui", help="启动图形界面（默认）")
    p_gui.set_defaults(func=_cmd_gui)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if not getattr(args, "func", None):
        # 不带子命令时直接打开界面，符合「本机工具」的使用方式
        return _cmd_gui(argparse.Namespace())
    try:
        return args.func(args)
    except Exception as exc:  # noqa: BLE001 - CLI 顶层兜底，打印可读错误
        print(f"[lineclean] 出错: {type(exc).__name__}: {exc}", file=sys.stderr)
        raise


if __name__ == "__main__":
    raise SystemExit(main())
