"""本机命令行接口。

常用命令（数据库默认 ``data/journal_review.db``，也可用 ``--db`` 或
环境变量 ``JOURNAL_REVIEW_DB`` 指定）：

    python -m journal_review.cli seed-sample --force
    python -m journal_review.cli distribute art-autumn --json
    python -m journal_review.cli fragments --article art-autumn
    python -m journal_review.cli claim frag-... --actor arbiter-chen
    python -m journal_review.cli decide frag-... --actor arbiter-chen \\
        --submission-id dec-001 --choice b --rationale "..."
    python -m journal_review.cli plan art-autumn
    python -m journal_review.cli apply-plan art-autumn --json
    python -m journal_review.cli version art-autumn-v3
"""

from __future__ import annotations

import argparse
import json
import sys
from typing import Any

from . import api, domain
from .seed import seed_canonical
from .storage import Store


def _emit(payload: Any, as_json: bool, human: str | None = None) -> int:
    if as_json:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    elif human is not None:
        print(human)
    else:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0


def _store(args: argparse.Namespace) -> Store:
    return Store(args.db)


def _fragment_human(f: dict[str, Any]) -> str:
    lines = [
        f"片段 {f['fragment_id']}  版本 {f['version_id']}  段落 {f['pid']}  状态 {f['status']}",
        f"  冲突类型：{f['reason_code']}",
        f"  说明：{f['reason']}",
    ]
    for m in f.get("annotations", []):
        lines.append(
            f"  原始意见 [{m['annotation_id']}] {m.get('reviewer_name')}（{m['reviewer']}）"
            f" / {m['kind']}：{api.describe_annotation(m)}"
        )
        if m.get("note"):
            lines.append(f"      备注：{m['note']}")
    d = f.get("decision")
    if d:
        lines.append(
            f"  裁决：{d['decision_id']} 提交编号 {d['submission_id']} "
            f"裁决人 {d['actor']} 选择 {d['choice']}"
            + (f"，理由：{d['rationale']}" if d.get("rationale") else "")
        )
    elif f.get("claimed_by"):
        lines.append(f"  已被 {f['claimed_by']} 领取（{f.get('claimed_at')}）")
    return "\n".join(lines)


def build_parser() -> argparse.ArgumentParser:
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument(
        "--db", default=api.default_db_path(),
        help="SQLite 数据库路径（默认 $JOURNAL_REVIEW_DB 或 data/journal_review.db）",
    )
    common.add_argument("--json", action="store_true", help="输出 JSON（便于脚本/并发校验）")

    parser = argparse.ArgumentParser(
        prog="python -m journal_review.cli",
        description="校刊双审校分发与合并的本机接口",
        parents=[common],
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_seed = sub.add_parser("seed-sample", parents=[common], help="写入虚构样例")
    p_seed.add_argument("--force", action="store_true", help="删除旧库后重建")

    sub.add_parser("articles", parents=[common], help="列出文章")

    p_versions = sub.add_parser("versions", parents=[common], help="列出文章的版本")
    p_versions.add_argument("article_id")

    p_reviews = sub.add_parser("reviews", parents=[common], help="列出审校记录")
    p_reviews.add_argument("--version")
    p_reviews.add_argument("--article")

    p_dist = sub.add_parser("distribute", parents=[common],
                             help="比对两份已交回审校，生成/刷新冲突片段")
    p_dist.add_argument("article_id")

    p_frags = sub.add_parser("fragments", parents=[common], help="列出待裁决/全部片段")
    p_frags.add_argument("--article")
    p_frags.add_argument("--version")
    p_frags.add_argument("--status", choices=["pending", "claimed", "decided"])

    p_frag = sub.add_parser("fragment", parents=[common], help="查看片段与两条原始意见")
    p_frag.add_argument("fragment_id")

    p_claim = sub.add_parser("claim", parents=[common], help="领取待裁决片段")
    p_claim.add_argument("fragment_id")
    p_claim.add_argument("--actor", required=True, help="演示身份，如 arbiter-chen")

    p_decide = sub.add_parser("decide", parents=[common], help="提交裁决（提交编号防重）")
    p_decide.add_argument("fragment_id")
    p_decide.add_argument("--actor", required=True)
    p_decide.add_argument("--submission-id", required=True, help="客户端生成的提交编号")
    p_decide.add_argument("--choice", choices=["a", "b", "custom", "drop"])
    p_decide.add_argument("--select-annotation", dest="select_annotation_id")
    p_decide.add_argument("--custom-text")
    p_decide.add_argument("--rationale")

    p_plan = sub.add_parser("plan", parents=[common], help="生成合并计划（对齐最新版本）")
    p_plan.add_argument("article_id")
    p_plan.add_argument("--target-version")

    p_apply = sub.add_parser("apply-plan", parents=[common], help="应用可一起应用的决定，生成新版本")
    p_apply.add_argument("article_id")
    p_apply.add_argument("--actor", default="editor-demo")
    p_apply.add_argument("--label")

    p_ver = sub.add_parser("version", parents=[common], help="查看某版本段落正文")
    p_ver.add_argument("version_id")

    p_applied = sub.add_parser("applied", parents=[common], help="查看合并留痕")
    p_applied.add_argument("--article")

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    try:
        if args.command == "seed-sample":
            info = seed_canonical(args.db, force=args.force)
            return _emit(info, args.json,
                         f"样例已写入 {info['db_path']}"
                         + ("（已存在，跳过）" if info.get("already_seeded") else ""))

        with _store(args) as store:
            if args.command == "articles":
                data = store.list_articles()
                human = "\n".join(f"{a['article_id']}  {a['title']}  ({a['created_at']})"
                                  for a in data) or "（暂无文章，先运行 seed-sample）"
                return _emit(data, args.json, human)

            if args.command == "versions":
                data = store.list_versions(args.article_id)
                human = "\n".join(
                    f"{v['version_id']}  seq={v['seq']}  {v['label']}"
                    + (f"  注：{v['note']}" if v.get("note") else "")
                    for v in data
                ) or "（无版本）"
                return _emit(data, args.json, human)

            if args.command == "reviews":
                data = store.list_reviews(version_id=args.version, article_id=args.article)
                human = "\n".join(
                    f"{r['review_id']}  {r['version_id']}  {r['reviewer']}"
                    f"（{r['display_name']}）  {r['status']}"
                    + (f" 交回于 {r['submitted_at']}" if r.get("submitted_at") else "  [草稿，互不可见]")
                    for r in data
                ) or "（无审校记录）"
                return _emit(data, args.json, human)

            if args.command == "distribute":
                result = api.distribute(store, args.article_id)
                human = (
                    f"分发完成：依据 {result['source_version']['version_id']}，"
                    f"可见已交回意见 {result['annotation_count']} 条，"
                    f"归组出冲突片段 {result['fragment_count']} 个：\n"
                    + "\n".join(
                        f"  - {f['fragment_id']} 段落 {f['pid']} [{f['reason_code']}] {f['status']}"
                        for f in result["fragments"]
                    )
                )
                return _emit(result, args.json, human)

            if args.command == "fragments":
                data = store.list_fragments(
                    article_id=args.article, version_id=args.version, status=args.status
                )
                if args.json:
                    return _emit(data, True)
                human = "\n\n".join(_fragment_human(f) for f in data) or "（没有片段）"
                return _emit(data, False, human)

            if args.command == "fragment":
                f = store.get_fragment(args.fragment_id)
                if f is None:
                    raise KeyError(args.fragment_id)
                return _emit(f, args.json, _fragment_human(f))

            if args.command == "claim":
                result = api.claim(store, args.fragment_id, args.actor)
                if args.json:
                    return _emit(result, True)
                if result["accepted"]:
                    return _emit(result, False,
                                 f"领取成功：{args.fragment_id} → {args.actor}"
                                 f"（claim_token={result['claim_token'][:8]}…）")
                return _emit(result, False,
                              f"领取未生效：{result['outcome']}；"
                              f"当前状态 {result['fragment']['status']}，"
                              f"处理人 {result['fragment'].get('claimed_by') or result['fragment'].get('decided_by')}")

            if args.command == "decide":
                result = api.submit_decision(
                    store,
                    fragment_id=args.fragment_id,
                    actor=args.actor,
                    submission_id=args.submission_id,
                    choice=args.choice,
                    select_annotation_id=args.select_annotation_id,
                    custom_text=args.custom_text,
                    rationale=args.rationale,
                )
                if args.json:
                    return _emit(result, True)
                d = result["decision"]
                if result["outcome"] == "accepted":
                    msg = f"裁决已接收：{args.fragment_id} ← {args.actor} 选择 {d['choice']}（决定 {d['decision_id']}）"
                elif result["outcome"] == "duplicate_submission":
                    msg = (f"提交编号 {args.submission_id} 已存在，幂等返回原决定 "
                           f"{d['decision_id']}，未重复写入")
                else:
                    msg = (f"该片段已被 {result['fragment'].get('decided_by')} 决定："
                           f"决定 {d['decision_id']}（{d['actor']} 选择 {d['choice']}）；"
                           f"本次结果未接收")
                return _emit(result, False, msg)

            if args.command == "plan":
                plan = api.build_plan(store, args.article_id, args.target_version)
                return _emit(plan, args.json, domain.render_plan_text(plan))

            if args.command == "apply-plan":
                result = api.apply_plan(store, args.article_id,
                                        actor=args.actor, label=args.label)
                human = [
                    f"已生成合并新版本 {result['new_version_id']}（{result['new_label']}）",
                    f"应用 {len(result['applied'])} 处：",
                ]
                for a in result["applied"]:
                    human.append(f"  ✓ [{a['key']}] 段落 {a['pid']}｜{a['provenance_text']}｜{a['change_desc']}")
                if result["skipped"]:
                    human.append(f"单列未应用 {len(result['skipped'])} 处：")
                    for s in result["skipped"]:
                        human.append(f"  ! [{s['key']}] 段落 {s['pid']} {s['status']}：{s['reason']}")
                return _emit(result, args.json, "\n".join(human))

            if args.command == "version":
                v = store.get_version(args.version_id)
                if v is None:
                    raise KeyError(args.version_id)
                paras = store.get_paragraphs(args.version_id)
                human = f"版本 {v['version_id']}（seq={v['seq']}）《{v['label']}》\n"
                if v.get("note"):
                    human += f"说明：{v['note']}\n"
                human += "\n".join(f"  [{p['ord']}] {p['pid']}: {p['text']}" for p in paras)
                return _emit(
                    {"version": v, "paragraphs": paras},
                    args.json, human,
                )

            if args.command == "applied":
                data = store.list_applied_items(args.article)
                human = "\n".join(
                    f"{a['target_version_id']}  {a['item_key']}  段落 {a['pid']}  "
                    f"{a['status']}  来源={a['provenance']}"
                    for a in data
                ) or "（尚无合并留痕，先运行 apply-plan）"
                return _emit(data, args.json, human)

        parser.error(f"未实现的命令: {args.command}")
        return 2

    except (KeyError, ValueError) as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
