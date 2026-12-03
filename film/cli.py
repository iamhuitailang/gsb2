"""命令行入口：起本机接口服务，或直接做批次化查询 / 重启复核。

示例：
  python3 -m film.cli serve --port 8765
  python3 -m film.cli page --book CE-46875 --page 3 --batch B1
  python3 -m film.cli frame --reel R1 --frame 9 --batch B1 --json
  python3 -m film.cli batches
  python3 -m film.cli missing --batch B2
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any

from . import __version__
from .service import FilmService
from .state import ConflictError, DomainError, NotFoundError


def _print_json(obj: Any) -> None:
    print(json.dumps(obj, ensure_ascii=False, indent=2))


def _human_page(v: dict[str, Any]) -> None:
    b = v["batch"]
    print(f"册号 {v['book_id']}  第 {v['page']} 页  ｜ 查询批次 {b['batch_id']}（{b['label']}）")
    print(f"公布时间 {b['published_at']}  公布方 {b['submitter']}")
    print("-" * 72)
    if not v["copies"]:
        print("该页在本批次没有登记副本。")
    for c in v["copies"]:
        badge = "★ 首选" if c["is_preferred"] else f"第 {c['rank']} 候选（另一份可追踪）"
        avail = "帧可读" if c["frame_available"] else f"帧缺失（{c['frame_status']}）"
        print(
            f"  [{c['rank']}] {badge}  {c['frame_label']}  "
            f"旧抄找号 {c['legacy_code']}  [{avail}]"
        )
        print(f"       副本 {c['copy_id']}｜{c['index_edition']}")
        print(f"       线索：{c['source_note']}")
    if v["other_copies"]:
        print(f"  → 另有 {len(v['other_copies'])} 份副本可沿 copy_id 追踪："
              + "、".join(c["copy_id"] for c in v["other_copies"]))
    if v["missing_frame_reservations"]:
        print("  缺帧保留位：")
        for m in v["missing_frame_reservations"]:
            print(f"    · {m['frame_label']}（段 {m['segment_id']}）→ 第 {m['page']} 页，"
                  f"旧抄找号 {m.get('legacy_code')}，帧位保留")
    if v.get("open_conflicts"):
        print(f"  ⚠ 当前有 {len(v['open_conflicts'])} 条未裁决线索冲突：")
        for cf in v["open_conflicts"]:
            print(f"    · {cf['conflict_id']}（{cf['submitter']}）：{cf['claim']}")


def _human_frame(v: dict[str, Any]) -> None:
    b = v["batch"]
    print(f"按卷加帧查询：{v['frame_label']}（{v['reel_label']}）｜ 批次 {b['batch_id']}")
    print("-" * 72)
    print(f"  固定帧位范围：{v['fixed_frame_range'][0]}–{v['fixed_frame_range'][1]}")
    seg = v.get("segment")
    if seg:
        print(f"  所属帧号段：{seg['segment_id']}  帧 {seg['frame_start']}–{seg['frame_end']}"
              f"  → 册页 {seg['page_start']} 起连续")
        print(f"  对应册内页码：第 {v['page']} 页")
        print(f"  映射依据：{v['mapping_basis']}")
        print(f"  段说明：{seg.get('note')}")
    else:
        print(f"  对应册内页码：{v['page']}")
        print(f"  映射依据：{v['mapping_basis']}")
    status_cn = {"present": "在架可读", "missing": "缺失（帧位保留）"}.get(v["frame_status"], v["frame_status"])
    print(f"  帧状态：{status_cn}")
    if v.get("legacy_code"):
        print(f"  旧抄找编号：{v['legacy_code']}")
    if v.get("indexed_copy_ids"):
        print(f"  著录副本：{', '.join(v['indexed_copy_ids'])}")
    print(f"  备注：{v.get('note')}")


def _human_batches(batches: list[dict[str, Any]]) -> None:
    print(f"已公布批次（{len(batches)}）：")
    for b in batches:
        base = "基线" if b["baseline"] else f"基于 {b['parent_id']}"
        print(f"  {b['batch_id']}  seq={b['seq']}  {b['published_at']}  {b['submitter']}")
        print(f"       {b['label']}")
        print(f"       {base}｜操作 {b['op_count']} 项｜{b['summary']}")


def _human_missing(v: dict[str, Any]) -> None:
    print(f"缺页/缺帧保留记录 ｜ 批次 {v['batch']['batch_id']} ｜ 共 {v['count']} 条")
    print("-" * 72)
    for r in v["records"]:
        kind = "整段缺段" if r["missing_kind"] == "segment_gap" else "单帧判缺"
        print(
            f"  {r['frame_label']}  {kind}  对应第 {r['page']} 页（段 {r['segment_id']}）"
            f"  旧抄找号 {r.get('legacy_code') or '—'}"
        )
    if not v["records"]:
        print("  （本批次没有缺失记录）")


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="film.cli",
        description="缩微胶片接头重拍 · 本机版本化查询接口（虚构演示数据 CE-46875）",
    )
    p.add_argument("--db", default=None, help="SQLite 路径（默认 data/filmindex.db，或环境变量 FILM_DB）")
    p.add_argument("--version", action="version", version=f"film-index {__version__}")
    sub = p.add_subparsers(dest="command", required=True)

    serve = sub.add_parser("serve", help="启动本机 HTTP 接口与演示控制台")
    serve.add_argument("--host", default="127.0.0.1")
    serve.add_argument("--port", type=int, default=8765)

    sub.add_parser("seed", help="初始化/补建数据库与 B1 公布批次")

    b = sub.add_parser("batches", help="列出已公布批次")
    b.add_argument("--json", action="store_true")

    bd = sub.add_parser("batch", help="查看单个批次详情")
    bd.add_argument("batch_id")
    bd.add_argument("--json", action="store_true")

    pg = sub.add_parser("page", help="按册号+册内页码查询（可指定批次）")
    pg.add_argument("--book", default="CE-46875")
    pg.add_argument("--page", type=int, required=True)
    pg.add_argument("--batch", default="head")
    pg.add_argument("--json", action="store_true")

    fr = sub.add_parser("frame", help="按卷号+帧号查询（可指定批次）")
    fr.add_argument("--reel", required=True)
    fr.add_argument("--frame", type=int, required=True)
    fr.add_argument("--batch", default="head")
    fr.add_argument("--json", action="store_true")

    ms = sub.add_parser("missing", help="列出缺段/缺帧保留记录")
    ms.add_argument("--batch", default="head")
    ms.add_argument("--json", action="store_true")

    rl = sub.add_parser("reels", help="列出卷与固定帧号段")
    rl.add_argument("--batch", default="head")
    rl.add_argument("--json", action="store_true")

    cf = sub.add_parser("conflicts", help="列出保留的线索冲突")
    cf.add_argument("--json", action="store_true")

    return p


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    import os

    db_path = args.db or os.environ.get("FILM_DB") or str(
        Path(__file__).resolve().parent.parent / "data" / "filmindex.db"
    )
    service = FilmService(db_path=db_path)

    try:
        if args.command == "serve":
            from .api import serve

            serve(service, host=args.host, port=args.port)
            return 0

        if args.command == "seed":
            print(f"已就绪：{db_path}")
            _human_batches(service.list_batches())
            return 0

        if args.command == "batches":
            data = service.list_batches()
            _print_json({"batches": data}) if args.json else _human_batches(data)
            return 0

        if args.command == "batch":
            data = service.batch_info(args.batch_id)
            _print_json({"batch": data}) if args.json else _human_batches([data])
            return 0

        if args.command == "page":
            data = service.page_lookup(args.book, args.page, args.batch)
            _print_json(data) if args.json else _human_page(data)
            return 0

        if args.command == "frame":
            data = service.frame_lookup(args.reel, args.frame, args.batch)
            _print_json(data) if args.json else _human_frame(data)
            return 0

        if args.command == "missing":
            data = service.missing_list(args.batch)
            _print_json(data) if args.json else _human_missing(data)
            return 0

        if args.command == "reels":
            data = service.list_reels(args.batch)
            if args.json:
                _print_json({"reels": data})
            else:
                for r in data:
                    print(f"{r['reel_id']} {r['label']}｜固定帧位 1–{r['frame_count']}｜{r['note']}")
                    for s in r["segments"]:
                        print(
                            f"    {s['segment_id']} 帧{s['frame_start']}-{s['frame_end']} "
                            f"→ 页{s['page_start']} 起｜{s['status']}｜{s['note']}"
                        )
            return 0

        if args.command == "conflicts":
            data = service.list_conflicts()
            if args.json:
                _print_json({"conflicts": data})
            else:
                print(f"未裁决冲突 {len(data)} 条：")
                for c in data:
                    print(f"  {c['conflict_id']}｜{c['page_key']}｜{c['submitter']}：{c['claim']}")
            return 0

        parser.error(f"未知命令：{args.command}")
        return 2
    except ConflictError as exc:
        _print_json({"ok": False, "error": "conflict", "message": str(exc), "conflict": exc.report})
        return 4
    except NotFoundError as exc:
        print(f"未找到：{exc}", file=sys.stderr)
        return 1
    except DomainError as exc:
        print(f"参数/规则错误：{exc}", file=sys.stderr)
        return 2
    finally:
        service.close()


if __name__ == "__main__":
    raise SystemExit(main())
