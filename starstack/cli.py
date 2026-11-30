"""starstack 命令行入口。

通用约定
--------
* 工程文件(``-p/--project``)保存帧名单和每帧矩形排除区, 是可复现的载体;
* 工程里的相对路径相对工程文件所在目录解析;
* 矩形坐标一律为半开 ``[x0, x1) x [y0, y1)``, 原点左上角。

子命令总览
----------
init/frames/view/accumulate/query  读图、逐张查看、亮部累积、反查贡献帧
mask add/clear/list                 只针对个别帧的排除区
stack                               叠帧并导出叠图/来源图/缺失图/来源表
synth                               程序化造星轨+亮线测试数据
verify                              与干净真值核对遮罩残差与误改
"""

from __future__ import annotations

import argparse
import json
import os
import sys

import numpy as np
from PIL import Image

from .geometry import bresenham, rasterize_regions, rect_around_segment
from .io_utils import (
    colorize_source,
    load_frames,
    load_gray,
    save_gray,
    save_missing_png,
    save_provenance_csv,
    save_source_png,
    sha256_file,
)
from .project import (
    add_exclusion,
    clear_exclusions,
    frames_from_glob,
    frames_from_list,
    load_project,
    new_project,
    resolve_frame_path,
    save_project,
)
from .stack import TIE_RULE, lightening_stack
from .synth import generate_dataset
from .verify import build_exclusion_masks, verify_against_truth


# ---------------------------------------------------------------- 路径辅助


def _abs_paths(project, project_path):
    return [resolve_frame_path(project, i, project_path) for i in range(len(project["frames"]))]


def _load_project_frames(args):
    project = load_project(args.project)
    paths = _abs_paths(project, args.project)
    frames = load_frames(paths)
    return project, paths, frames


def _rect(s):
    parts = [int(v) for v in s.replace(",", " ").split()]
    if len(parts) != 4:
        raise argparse.ArgumentTypeError(f"矩形需要 x0,y0,x1,y1 四个整数, 收到: {s!r}")
    return parts


# ---------------------------------------------------------------- 子命令


def cmd_init(args):
    if args.list:
        paths = frames_from_list(args.list)
    elif args.glob:
        paths = frames_from_glob(args.glob)
    elif args.inputs:
        paths = list(args.inputs)
    else:
        raise SystemExit("init 需要 --glob、--list 或若干帧路径之一")
    project = new_project(paths, fill_value=args.fill_value)
    save_project(project, args.project)
    print(f"已建工程 {args.project}: {len(paths)} 帧, fill_value={args.fill_value}")
    for i, p in enumerate(paths):
        print(f"  [{i:3d}] {p}")


def cmd_frames(args):
    project = load_project(args.project)
    print(f"工程 {args.project}, 共 {len(project['frames'])} 帧:")
    for i, p in enumerate(project["frames"]):
        rects = project.get("exclusions", {}).get(str(i), [])
        tag = f"  排除区 {len(rects)} 个" if rects else ""
        print(f"  [{i:3d}] {p}{tag}")
    print(f"平局规则: {project.get('tie_rule', TIE_RULE)}")


def cmd_view(args):
    project = load_project(args.project)
    paths = _abs_paths(project, args.project)
    if not 0 <= args.index < len(paths):
        raise SystemExit(f"帧索引 {args.index} 超出范围 0..{len(paths) - 1}")
    arr = load_gray(paths[args.index])
    regions = project.get("exclusions", {}).get(str(args.index), [])
    print(f"帧 {args.index}: {paths[args.index]}")
    print(f"  形状={arr.shape} dtype={arr.dtype} min={arr.min()} max={arr.max()} "
          f"mean={arr.mean():.2f} 亮像素(>128)={int((arr > 128).sum())}")
    print(f"  本帧排除区: {regions if regions else '无'}")
    if args.output:
        rgb = np.stack([arr, arr, arr], axis=-1)
        if regions:
            mask = rasterize_regions(regions, arr.shape)
            rgb[mask] = (rgb[mask] // 2) + np.array([127, 0, 0], np.uint8)
        Image.fromarray(rgb, mode="RGB").save(args.output)
        print(f"  已存带排除区标注的预览: {args.output}")


def cmd_accumulate(args):
    project, paths, frames = _load_project_frames(args)
    n, h, w = frames.shape
    running = np.full((h, w), project.get("fill_value", 0), dtype=frames.dtype)
    if args.save_each:
        os.makedirs(args.save_each, exist_ok=True)
    print(f"逐帧亮部累积(变亮混合), 共 {n} 帧, 形状 {(h, w)}:")
    print(f"{'frame':>5} {'new_pixels':>10} {'running_max':>11} {'bright(>128)':>12}")
    for i in range(n):
        new_pixels = int((frames[i] > running).sum())
        running = np.maximum(running, frames[i])
        print(f"{i:>5} {new_pixels:>10} {int(running.max()):>11} {int((running > 128).sum()):>12}")
        if args.save_each:
            save_gray(os.path.join(args.save_each, f"acc_{i:03d}.png"), running)
    if args.save_each:
        print(f"每步累积图已存入 {args.save_each}/acc_*.png")
    if args.output:
        save_gray(args.output, running)
        print(f"最终累积图: {args.output}")


def cmd_query(args):
    project, paths, frames = _load_project_frames(args)
    x, y = args.x, args.y
    n, h, w = frames.shape
    if not (0 <= x < w and 0 <= y < h):
        raise SystemExit(f"坐标 ({x},{y}) 超出图像范围 w={w} h={h}")
    exclusions = build_exclusion_masks(project, (h, w))
    vals = frames[:, y, x]
    order = np.argsort(-vals.astype(np.int16), kind="stable")
    print(f"像素 (x={x}, y={y}) 各帧贡献情况 (共 {n} 帧):")
    print(f"{'rank':>4} {'frame':>5} {'brightness':>10}  excluded  file")
    for rank, fi in enumerate(order):
        ex = bool(exclusions[fi][y, x]) if exclusions[fi] is not None else False
        mark = "EXCLUDED" if ex else ""
        print(f"{rank:>4} {int(fi):>5} {int(vals[fi]):>10}  {mark:>8}  {os.path.basename(paths[fi])}")
    avail = [int(i) for i in range(n)
             if exclusions[i] is None or not exclusions[i][y, x]]
    if not avail:
        print("该像素在所有帧上都不可用 -> 缺失图会标记, 输出取 fill_value="
              f"{project.get('fill_value', 0)}")
        return
    winner = max(avail, key=lambda i: int(vals[i]))
    print(f"=> 实际采用帧 {winner} ({os.path.basename(paths[winner])}), "
          f"亮度 {int(vals[winner])}; 平局时取最早帧: {TIE_RULE}")


def _mask_add_from_meta(args, project):
    with open(args.from_meta, "r", encoding="utf-8") as fh:
        meta = json.load(fh)
    count = 0
    for ev in meta["line_events"]:
        if args.mode == "pixels":
            # 精确排除亮线经过的像素, 框内的星点峰值不受影响, 星轨不断。
            points = bresenham(ev["p0"], ev["p1"])
            add_exclusion(project, ev["frame"], {"type": "pixels", "points": points})
        else:
            rect = rect_around_segment(ev["p0"], ev["p1"], pad=args.pad)
            add_exclusion(project, ev["frame"], rect)
        count += 1
    return count

def cmd_mask(args):
    project = load_project(args.project)
    if args.mask_action == "add":
        if args.from_meta:
            n = _mask_add_from_meta(args, project)
            print(f"已从 {args.from_meta} 导入 {n} 个亮线排除区(模式={args.mode})")
        else:
            if args.frame is None:
                raise SystemExit("mask add 需要 --frame(或改用 --from-meta)")
            for rect in args.rect:
                add_exclusion(project, args.frame, rect)
                print(f"帧 {args.frame} 追加排除区 {rect}(半开, 只影响本帧)")
        save_project(project, args.project)
    elif args.mask_action == "clear":
        clear_exclusions(project, args.frame)
        save_project(project, args.project)
        target = "全部帧" if args.frame is None else f"帧 {args.frame}"
        print(f"已清除{target}的排除区")
    elif args.mask_action == "list":
        ex = project.get("exclusions", {})
        if not ex:
            print("当前没有任何排除区")
        total = 0
        for key in sorted(ex, key=lambda k: int(k)):
            for rect in ex[key]:
                total += 1
                print(f"  帧 {int(key):>3}: {rect}")
        print(f"共 {total} 个排除区, 分布在 {len(ex)} 帧上")


def cmd_stack(args):
    project, paths, frames = _load_project_frames(args)
    n, h, w = frames.shape
    exclusions = build_exclusion_masks(project, (h, w))
    stacked, source, missing = lightening_stack(
        frames, exclusions, fill_value=project.get("fill_value", 0)
    )
    os.makedirs(args.out_dir, exist_ok=True)
    out_stack = os.path.join(args.out_dir, "stack.png")
    out_source = os.path.join(args.out_dir, "source.png")
    out_missing = os.path.join(args.out_dir, "missing.png")
    out_csv = os.path.join(args.out_dir, "provenance.csv")
    out_manifest = os.path.join(args.out_dir, "manifest.json")
    save_gray(out_stack, stacked)
    save_source_png(out_source, source, n)
    save_missing_png(out_missing, missing)
    save_provenance_csv(out_csv, source, stacked, paths)

    manifest = {
        "tie_rule": TIE_RULE,
        "fill_value": project.get("fill_value", 0),
        "n_frames": n,
        "shape": [h, w],
        "missing_pixels": int(missing.sum()),
        "exclusions": project.get("exclusions", {}),
        "inputs": [
            {"index": i, "path": paths[i], "sha256": sha256_file(paths[i])}
            for i in range(n)
        ],
        "outputs": {
            "stack": os.path.basename(out_stack),
            "source": os.path.basename(out_source),
            "missing": os.path.basename(out_missing),
            "provenance": os.path.basename(out_csv),
        },
    }
    with open(out_manifest, "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    print(f"叠帧完成: {out_stack}")
    print(f"来源图: {out_source}  缺失图: {out_missing}  来源表: {out_csv}")
    print(f"manifest(含每帧 SHA-256 与排除区): {out_manifest}")
    print(f"缺失像素 {int(missing.sum())} 个; 平局规则: {TIE_RULE}")


def cmd_synth(args):
    meta = generate_dataset(
        args.out_dir, seed=args.seed, width=args.width, height=args.height,
        n_frames=args.frames, n_stars=args.stars, line_value=args.line_value,
    )
    print(f"合成场景已生成: {args.out_dir}")
    print(f"  {meta['n_frames']} 帧 {meta['width']}x{meta['height']}, "
          f"{meta['n_stars']} 颗沿弧线运动的星点")
    for ev in meta["line_events"]:
        print(f"  亮线: 帧 {ev['frame']}, {ev['p0']} -> {ev['p1']}, 亮度 {ev['value']}")
    print("  frames/ 为含亮线输入, clean/ 为不带亮线真值, truth_stack.png 为真值叠图")


def cmd_verify(args):
    project, paths, frames = _load_project_frames(args)
    truth_stack = load_gray(args.truth)
    truth_source = np.load(args.truth_source) if args.truth_source else None
    report = verify_against_truth(frames, project, truth_stack, truth_source)
    summary = {k: v for k, v in report.items()
               if k not in ("stacked", "source", "missing", "union_mask", "diff")}
    print("核对报告:")
    for k, v in summary.items():
        if isinstance(v, float):
            print(f"  {k}: {v:.6f}")
        else:
            print(f"  {k}: {v}")
    if args.report:
        with open(args.report, "w", encoding="utf-8") as fh:
            json.dump(summary, fh, ensure_ascii=False, indent=2)
            fh.write("\n")
        print(f"报告已存: {args.report}")
    if args.diff_png:
        Image.fromarray(
            colorize_source(report["source"], len(paths)), mode="RGB"
        ).save(os.path.splitext(args.diff_png)[0] + "_source.png")
        rgb = np.stack(
            [report["diff"].astype(np.uint8) * 255] * 3, axis=-1
        )
        Image.fromarray(rgb, mode="RGB").save(args.diff_png)
        print(f"差异图(白=不同): {args.diff_png}")
    # 遮罩画小/外部误改/外部来源不一致才算失败; 遮罩内线星重合的小残差
    # 是单帧信息上限, 只报告不判失败。
    bad = (report["outside_max_diff"] > 0
           or (report["source_mismatch"] or 0) > 0)
    if report["inside_residual_pixels"]:
        print(f"提示: 遮罩内 {report['inside_residual_pixels']} 个像素存在 "
              f"线星重合残差(最大 {report['inside_residual_max']}), 属单帧"
              "信息物理上限, 已由其它帧次佳值补位")
    return 1 if bad else 0


# ---------------------------------------------------------------- 参数解析


def build_parser():
    parser = argparse.ArgumentParser(prog="starstack", description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("init", help="从 glob / 顺序表 / 路径列表建工程")
    p.add_argument("-p", "--project", required=True)
    p.add_argument("--glob", dest="glob", help="glob 模式, 按文件名排序")
    p.add_argument("--list", dest="list", help="顺序表文本, 每行一帧")
    p.add_argument("--fill-value", type=int, default=0)
    p.add_argument("inputs", nargs="*", help="直接给出的帧路径(按给定顺序)")
    p.set_defaults(func=cmd_init)

    p = sub.add_parser("frames", help="列出工程帧名单与各帧排除区")
    p.add_argument("-p", "--project", required=True)
    p.set_defaults(func=cmd_frames)

    p = sub.add_parser("view", help="逐张查看单帧统计与本帧排除区")
    p.add_argument("-p", "--project", required=True)
    p.add_argument("-i", "--index", type=int, required=True)
    p.add_argument("-o", "--output", help="存一张标注了排除区的预览 PNG")
    p.set_defaults(func=cmd_view)

    p = sub.add_parser("accumulate", help="逐帧亮部累积, 观察每帧带来多少新高亮")
    p.add_argument("-p", "--project", required=True)
    p.add_argument("-o", "--output", help="最终累积图 PNG")
    p.add_argument("--save-each", metavar="DIR", help="把每一步的累积图都存进该目录")
    p.set_defaults(func=cmd_accumulate)

    p = sub.add_parser("query", help="查一个像素的最终亮度由哪一帧带来")
    p.add_argument("-p", "--project", required=True)
    p.add_argument("-x", type=int, required=True)
    p.add_argument("-y", type=int, required=True)
    p.set_defaults(func=cmd_query)

    pm = sub.add_parser("mask", help="管理个别帧的矩形排除区")
    msub = pm.add_subparsers(dest="mask_action", required=True)
    pa = msub.add_parser("add", help="给某帧加排除矩形(只影响该帧)")
    pa.add_argument("-p", "--project", required=True)
    pa.add_argument("-f", "--frame", type=int)
    pa.add_argument("-r", "--rect", type=_rect, action="append", default=[],
                    help="x0,y0,x1,y1 半开矩形, 可重复")
    pa.add_argument("--from-meta", metavar="META_JSON",
                    help="从 synth 的 meta.json 按亮线两端点自动生成排除区")
    pa.add_argument("--mode", choices=("pixels", "rect"), default="pixels",
                    help="--from-meta 的排除粒度: pixels 精确到亮线像素(默认), "
                         "rect 用外扩矩形框选")
    pa.add_argument("--pad", type=int, default=1, help="rect 模式矩形外扩像素")
    pc = msub.add_parser("clear", help="清除某帧(默认全部)排除区")
    pc.add_argument("-p", "--project", required=True)
    pc.add_argument("-f", "--frame", type=int)
    pl = msub.add_parser("list", help="列出全部排除区")
    pl.add_argument("-p", "--project", required=True)
    pm.set_defaults(func=cmd_mask)

    p = sub.add_parser("stack", help="叠帧并导出叠图/来源图/缺失图/来源表/manifest")
    p.add_argument("-p", "--project", required=True)
    p.add_argument("-o", "--out-dir", required=True)
    p.set_defaults(func=cmd_stack)

    p = sub.add_parser("synth", help="程序化生成星轨+两条亮线的测试场景")
    p.add_argument("-o", "--out-dir", required=True)
    p.add_argument("--seed", type=int, default=20261201)
    p.add_argument("--width", type=int, default=160)
    p.add_argument("--height", type=int, default=120)
    p.add_argument("--frames", type=int, default=36)
    p.add_argument("--stars", type=int, default=12)
    p.add_argument("--line-value", type=int, default=255)
    p.set_defaults(func=cmd_synth)

    p = sub.add_parser("verify", help="与干净真值核对遮罩残差与外部误改")
    p.add_argument("-p", "--project", required=True)
    p.add_argument("--truth", required=True, help="干净真值叠图(truth_stack.png)")
    p.add_argument("--truth-source", help="可选: 干净真值来源图 truth_source.npy")
    p.add_argument("--report", help="JSON 报告输出路径")
    p.add_argument("--diff-png", help="差异可视化 PNG")
    p.set_defaults(func=cmd_verify)

    return parser


def main(argv=None):
    args = build_parser().parse_args(argv)
    result = args.func(args)
    return int(result) if isinstance(result, int) else 0


if __name__ == "__main__":
    sys.exit(main())
