#!/usr/bin/env python3
"""端到端核对脚本：需求 1~5 的可重复验证。

做四件事：
  A. 隐私与版本锚定（临时库，进程内断言）：草稿互不可见；新版出现后，
     未交回意见仍停在原版 v1；交回后才参与比对，且删整段 vs 改词归为同一片段。
  B. 重建主样例 data/sample.db（虚构校刊 + 两份已交回审校 + v2 新版）。
  C. 跨进程并发：
     - 4 个进程同时领取 p3 片段 → 恰好 1 个领取成功；
     - 4 个进程同时对 p5 片段提交不同裁决（不同提交编号）→ 恰好 1 个结果被接收，
       其余看到“已决定”并拿到同一决定；同编号重放幂等；新编号晚到被拒。
  D. 新进程（模拟重启）读取 plan 与 apply-plan，断言分桶、来源标注与合并正文。

用法：
    python3 scripts/verify_sample.py            # 重建 data/sample.db 并全量核对
    python3 scripts/verify_sample.py --keep-db  # 不删除已有库（不推荐，样例状态会累积）

退出码 0 表示全部检查通过。
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO))

from journal_review import api  # noqa: E402
from journal_review.db import remove_db_files  # noqa: E402
from journal_review.seed import (  # noqa: E402
    ARTICLE_ID,
    PRIVACY_ARTICLE,
    PRIVACY_V1,
    PRIVACY_V2,
    seed_canonical,
    seed_privacy_case,
)
from journal_review.storage import Store  # noqa: E402

DB_PATH = REPO / "data" / "sample.db"


class Checker:
    def __init__(self) -> None:
        self.passed = 0
        self.failures: list[tuple[str, str]] = []

    def check(self, name: str, condition: bool, detail: str = "") -> bool:
        if condition:
            self.passed += 1
            print(f"    ✅ {name}")
        else:
            self.failures.append((name, detail))
            print(f"    ❌ {name}  {detail}")
        return bool(condition)

    def section(self, title: str) -> None:
        print("\n" + "■" * 74)
        print(f"  {title}")
        print("■" * 74)


def cli_env() -> dict[str, str]:
    env = os.environ.copy()
    env["PYTHONPATH"] = str(REPO) + (
        os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else ""
    )
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    return env


def run_cli(db: Path, *args: str, timeout: int = 120) -> subprocess.CompletedProcess:
    cmd = [sys.executable, "-m", "journal_review.cli", *args, "--db", str(db), "--json"]
    return subprocess.run(
        cmd, cwd=str(REPO), capture_output=True, text=True,
        timeout=timeout, env=cli_env(),
    )


def cli_json(db: Path, *args: str) -> dict | list:
    p = run_cli(db, *args)
    if p.returncode != 0:
        raise AssertionError(f"CLI 失败: {' '.join(args)}\nstdout={p.stdout}\nstderr={p.stderr}")
    try:
        return json.loads(p.stdout)
    except json.JSONDecodeError as exc:
        raise AssertionError(f"CLI 输出不是 JSON: {exc}\n{p.stdout[:500]}") from exc


def spawn_cli(db: Path, *args: str) -> subprocess.Popen:
    cmd = [sys.executable, "-m", "journal_review.cli", *args, "--db", str(db), "--json"]
    return subprocess.Popen(
        cmd, cwd=str(REPO), stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True, env=cli_env(),
    )


def parse_proc(proc: subprocess.Popen) -> dict:
    out, err = proc.communicate(timeout=120)
    if proc.returncode not in (0,):
        raise AssertionError(f"子进程退出码 {proc.returncode}\n{err}\n{out}")
    return json.loads(out)


# ---------------------------------------------------------------------------
# Phase A：隐私 + 版本锚定
# ---------------------------------------------------------------------------

def phase_privacy(chk: Checker) -> None:
    chk.section("A. 需求1：草稿互不可见；修改内容后未交回意见停在原版")
    with tempfile.TemporaryDirectory(prefix="jr-privacy-") as tmp:
        db = Path(tmp) / "privacy.db"
        info = seed_privacy_case(db, force=True)
        chk.check("隐私样例库已建立", Path(info["db_path"]).exists())

        with Store(str(db)) as store:
            # 两份都还是草稿：比对视图里一条意见都看不到
            visible = store.comparison_annotations(PRIVACY_V1)
            chk.check("两份审校交回前，比对视图看不到任何意见", visible == [],
                      f"实际 {len(visible)} 条")

            dist = api.distribute(store, PRIVACY_ARTICLE)
            chk.check("未交回时不分发冲突片段", dist["fragment_count"] == 0,
                      f"实际 {dist['fragment_count']}")

            # 甲的草稿意见锚定在 v1，且 v2 上没有带走任何意见
            pa = store.get_annotation("ann-pa1")
            chk.check("甲未交回的意见仍锚定原版 v1", pa and pa["version_id"] == PRIVACY_V1,
                      f"version_id={pa and pa['version_id']}")
            v2_anns = [a for a in store.list_annotations() if a["version_id"] == PRIVACY_V2]
            chk.check("新版 v2 不继承/不重锚任何未交回意见", v2_anns == [],
                      f"v2 意见数={len(v2_anns)}")

            # 交回后：两条意见可见，q2 上“删整段 vs 改词”归为同一片段
            store.submit_review("rev-pa")
            store.submit_review("rev-pb")
            visible = store.comparison_annotations(PRIVACY_V1)
            chk.check("两份交回后，比对视图可见 2 条原始意见", len(visible) == 2,
                      f"实际 {len(visible)}")

            dist = api.distribute(store, PRIVACY_ARTICLE)
            chk.check("交回后归组出 1 个冲突片段", dist["fragment_count"] == 1,
                      f"实际 {dist['fragment_count']}")
            if dist["fragments"]:
                f0 = dist["fragments"][0]
                chk.check("归组依据是同一版段落标识 q2", f0["pid"] == "q2", f0["pid"])
                chk.check("冲突类型=删整段 vs 段内改词",
                          f0["reason_code"] == "delete_paragraph_vs_edit",
                          f0["reason_code"])
                chk.check("片段同时保留两条原始意见",
                           set(f0["annotation_ids"]) == {"ann-pa1", "ann-pb1"},
                           str(f0["annotation_ids"]))
                kinds = {m["kind"] for m in f0["annotations"]}
                chk.check("两条原始意见类型分别为删整段/替换",
                          kinds == {"delete_paragraph", "replace_text"}, str(kinds))


# ---------------------------------------------------------------------------
# Phase B：重建主样例
# ---------------------------------------------------------------------------

def phase_seed(chk: Checker) -> None:
    chk.section("B. 重建并发/重启核对样例 data/sample.db")
    if "--keep-db" not in sys.argv:
        remove_db_files(DB_PATH)
    info = seed_canonical(DB_PATH, force="--keep-db" not in sys.argv)
    chk.check("主样例已写入", Path(info["db_path"]).exists())
    with Store(str(DB_PATH)) as store:
        arts = store.list_articles()
        chk.check("包含虚构文章", any(a["article_id"] == ARTICLE_ID for a in arts),
                  str([a["article_id"] for a in arts]))
        chk.check("v1/v2 两个版本齐备",
                  {v["version_id"] for v in store.list_versions(ARTICLE_ID)}
                  == {"art-autumn-v1", "art-autumn-v2"})
        chk.check("两份审校均已交回",
                  store.submitted_review_count("art-autumn-v1") == 2)


# ---------------------------------------------------------------------------
# Phase C/D：分发 + 跨进程并发
# ---------------------------------------------------------------------------

def phase_concurrency(chk: Checker) -> dict:
    chk.section("C. 分发：按同一版段落标识归组冲突片段")
    dist = cli_json(DB_PATH, "distribute", ARTICLE_ID)
    pids = {f["pid"]: f for f in dist["fragments"]}
    chk.check("分出 3 个待裁决片段（p2/p3/p5）",
              set(pids) == {"p2", "p3", "p5"}, str(sorted(pids)))
    f2 = pids["p2"]
    chk.check("p2 = 删整段(a2) vs 改一词(b2)",
              f2["reason_code"] == "delete_paragraph_vs_edit"
              and set(f2["annotation_ids"]) == {"ann-a2", "ann-b2"},
              f"{f2['reason_code']} {f2['annotation_ids']}")

    chk.section("D1. 并发领取 p3：4 个进程同时 claim")
    f3 = pids["p3"]["fragment_id"]
    claim_procs = [
        spawn_cli(DB_PATH, "claim", f3, "--actor", f"race-claim-{i}")
        for i in range(1, 5)
    ]
    claim_results = [parse_proc(p) for p in claim_procs]
    claim_wins = [r for r in claim_results if r.get("accepted")]
    chk.check("恰好 1 个领取成功", len(claim_wins) == 1,
              f"accepted={len(claim_wins)}")
    winners_actor = claim_wins[0]["actor"] if claim_wins else None
    claimed_by = {r["fragment"]["claimed_by"] for r in claim_results}
    chk.check("所有进程看到同一领取人", claimed_by == {winners_actor},
              f"claimed_by={claimed_by} winner={winners_actor}")
    chk.check("失败方看到 already_claimed",
              all(r["outcome"] == "already_claimed" for r in claim_results
                  if not r.get("accepted")),
              str([r.get("outcome") for r in claim_results]))

    chk.section("D2. 并发裁决 p5：4 个进程、4 个不同提交编号、不同选择")
    f5 = pids["p5"]["fragment_id"]
    specs = [
        ("race-p5-w1", "race-arbiter-1", "a", None),
        ("race-p5-w2", "race-arbiter-2", "b", None),
        ("race-p5-w3", "race-arbiter-3", "custom", "余晖"),
        ("race-p5-w4", "race-arbiter-4", "a", None),
    ]
    dec_procs = [
        spawn_cli(DB_PATH, "decide", f5,
                  "--actor", actor, "--submission-id", sid,
                  "--choice", choice, *([] if custom is None else ["--custom-text", custom]))
        for sid, actor, choice, custom in specs
    ]
    dec_results = [parse_proc(p) for p in dec_procs]
    accepted = [r for r in dec_results if r.get("accepted") and r.get("outcome") == "accepted"]
    chk.check("恰好 1 个裁决结果被接收", len(accepted) == 1,
              f"accepted={[r.get('outcome') for r in dec_results]}")
    winner = accepted[0]
    winner_sid = winner["decision"]["submission_id"]
    winner_did = winner["decision"]["decision_id"]
    winner_actor = winner["decision"]["actor"]
    chk.check("其余 3 个进程看到 already_decided 并拿到同一决定",
              all((not r.get("accepted")) and r.get("outcome") == "already_decided"
                  and r["decision"]["decision_id"] == winner_did
                  for r in dec_results if r is not winner),
              str([(r.get("outcome"), r.get("decision", {}).get("decision_id"))
                   for r in dec_results]))

    with Store(str(DB_PATH)) as store:
        decisions = store.list_decisions(f5)
        chk.check("数据库中 p5 片段只有 1 条决定（提交编号 UNIQUE + 条件更新）",
                  len(decisions) == 1, f"实际 {len(decisions)} 条")
        frag = store.get_fragment(f5)
        chk.check("片段状态=decided，decided_by 与获胜进程一致",
                  frag["status"] == "decided" and frag["decided_by"] == winner_actor,
                  f"status={frag['status']} decided_by={frag['decided_by']} winner={winner_actor}")

    chk.section("D3. 提交编号防重复：同号重放幂等；新号晚到被拒")
    wd = winner["decision"]
    replay_args = [
        "decide", f5, "--actor", wd["actor"],
        "--submission-id", wd["submission_id"], "--choice", wd["choice"],
    ]
    if wd["choice"] == "custom":
        replay_args += ["--custom-text", wd["payload"]["custom_text"]]
    replay = cli_json(DB_PATH, *replay_args)
    chk.check("同一提交编号重放返回原决定且标记 idempotent",
              replay.get("idempotent_replay") is True
              and replay["decision"]["decision_id"] == winner_did,
              str(replay.get("outcome")))
    late = cli_json(DB_PATH, "decide", f5, "--actor", "race-arbiter-late",
                    "--submission-id", "race-p5-late-001", "--choice", "b")
    chk.check("新提交编号在已决定后被拒并回传已有决定",
              late.get("accepted") is False and late.get("outcome") == "already_decided"
              and late["decision"]["decision_id"] == winner_did,
              str(late.get("outcome")))
    with Store(str(DB_PATH)) as store:
        chk.check("重放/晚到后决定仍只有 1 条",
                  len(store.list_decisions(f5)) == 1)

    return {"f2": f2["fragment_id"], "f3": f3, "f5": f5,
            "p5_winner_actor": winner_actor, "p5_winner_choice": winner["decision"]["choice"],
            "p5_winner_sid": winner_sid}


# ---------------------------------------------------------------------------
# Phase E：第三审校处理 p2/p3（确定性裁决）
# ---------------------------------------------------------------------------

def phase_adjudicate_scripted(chk: Checker, ids: dict) -> None:
    chk.section("E. 第三审校陈主编处理 p2（采纳乙的一词之改）与 p3（自定义文案）")
    claim2 = cli_json(DB_PATH, "claim", ids["f2"], "--actor", "arbiter-chen")
    chk.check("陈主编领取 p2 成功", claim2.get("accepted") is True, str(claim2.get("outcome")))

    d2 = cli_json(
        DB_PATH, "decide", ids["f2"], "--actor", "arbiter-chen",
        "--submission-id", "dec-p2-chen-001", "--choice", "b",
        "--rationale", "删整段会丢掉运动会场面；保留段落，采纳乙把“准时”改“如期”。",
    )
    chk.check("p2 裁决接收，选择 b 且绑定 ann-b2",
              d2.get("accepted") is True and d2["decision"]["choice"] == "b"
              and d2["decision"]["selected_annotation_id"] == "ann-b2",
              json.dumps(d2.get("decision"), ensure_ascii=False))
    d2_replay = cli_json(
        DB_PATH, "decide", ids["f2"], "--actor", "arbiter-chen",
        "--submission-id", "dec-p2-chen-001", "--choice", "b",
        "--rationale", "重复提交同样编号",
    )
    chk.check("p2 同提交编号重放不产生第二条决定",
              d2_replay.get("idempotent_replay") is True, str(d2_replay.get("outcome")))

    d3 = cli_json(
        DB_PATH, "decide", ids["f3"], "--actor", "arbiter-chen",
        "--submission-id", "dec-p3-chen-001", "--choice", "custom",
        "--custom-text", "快得像离弦之箭",
        "--rationale", "两种比喻都常见，裁决重写为“快得像离弦之箭”。",
    )
    chk.check("p3 自定义裁决接收",
              d3.get("accepted") is True and d3["decision"]["choice"] == "custom"
              and d3["decision"]["payload"].get("custom_text") == "快得像离弦之箭",
              json.dumps(d3.get("decision"), ensure_ascii=False))

    detail2 = cli_json(DB_PATH, "fragment", ids["f2"])
    chk.check("片段详情可同时看到两条原始意见",
              {m["annotation_id"] for m in detail2["annotations"]} == {"ann-a2", "ann-b2"}
              and detail2["decision"]["submission_id"] == "dec-p2-chen-001")


# ---------------------------------------------------------------------------
# Phase F：重启后计划 + 应用
# ---------------------------------------------------------------------------

def phase_restart_plan_and_apply(chk: Checker) -> dict:
    chk.section("F. 重启核对：新进程读取合并计划（对齐 v2）")
    # 先取人类可读报告打印到核对日志（全新解释器进程，模拟重启后查看）
    p = subprocess.run(
        [sys.executable, "-m", "journal_review.cli", "plan", ARTICLE_ID, "--db", str(DB_PATH)],
        cwd=str(REPO), capture_output=True, text=True, env=cli_env(), timeout=120,
    )
    print(p.stdout)
    if p.returncode != 0:
        print(p.stderr)
        chk.check("plan 命令退出码 0", False, f"rc={p.returncode}")
        return {}

    plan = cli_json(DB_PATH, "plan", ARTICLE_ID)
    c = plan["counts"]
    chk.check("可一起应用 = 4 处", c["applicable"] == 4, str(c))
    chk.check("其中两份意见一致 = 1（p1）", c["applicable_from_both_reviews"] == 1, str(c))
    chk.check("其中单份审校 = 2（p4 插入/改词）",
              c["applicable_from_single_review"] == 2, str(c))
    chk.check("其中第三次裁决 = 1（p2）", c["applicable_from_arbiter"] == 1, str(c))
    chk.check("单列 3 处：移位 1（p6）+ 文本冲突 2（p3/p5）",
              c["manual_moved"] == 1 and c["manual_text_conflict"] == 2
              and c["manual_missing"] == 0, str(c))
    chk.check("无未裁决片段；批注 1 条", c["pending"] == 0 and c["notes"] == 1, str(c))

    by_pid: dict[str, list[dict]] = {}
    for item in plan["applicable"] + plan["manual"]:
        by_pid.setdefault(item["pid"], []).append(item)

    p1 = next(i for i in plan["applicable"] if i["pid"] == "p1")
    chk.check("p1 来源标注=两份意见一致(both)",
              p1["provenance"] == "both" and p1["decision_origin"] == "reviews"
              and p1["placement"]["code"] == "reusable",
              p1["provenance_text"])

    p4_items = [i for i in plan["applicable"] if i["pid"] == "p4"]
    chk.check("p4 两处兼容修改分别来自甲(插入)和乙(改词)",
              {i["provenance"] for i in p4_items} == {"reviewer-a", "reviewer-b"}
              and all(i["placement"]["code"] == "reusable" for i in p4_items),
              str([(i["provenance"], i["change_desc"]) for i in p4_items]))

    p2 = next(i for i in plan["applicable"] if i["pid"] == "p2")
    chk.check("p2 可应用项来自第三次裁决（陈主编采纳乙）",
              p2["decision_origin"] == "arbiter" and p2["arbiter"] == "arbiter-chen"
              and p2["choice"] == "b" and p2["placement"]["code"] == "reusable",
              p2["provenance_text"])

    m_p3 = next(i for i in plan["manual"] if i["pid"] == "p3")
    m_p5 = next(i for i in plan["manual"] if i["pid"] == "p5")
    m_p6 = next(i for i in plan["manual"] if i["pid"] == "p6")
    chk.check("p3 裁决存在但 v2 文本已改写 → text_conflict 单列",
              m_p3["decision_origin"] == "arbiter"
              and m_p3["placement"]["code"] == "text_conflict",
              m_p3["placement"]["label"])
    chk.check("p5 并发胜出裁决 → 同样因 v2 已改字而 text_conflict 单列",
              m_p5["decision_origin"] == "arbiter"
              and m_p5["placement"]["code"] == "text_conflict",
              f"arbiter={m_p5.get('arbiter')}；{m_p5['placement']['label']}")
    chk.check("p6 甲的改词因段落调序 → moved 单列，来源仍是单份审校",
              m_p6["decision_origin"] == "reviews" and m_p6["provenance"] == "reviewer-a"
              and m_p6["placement"]["code"] == "moved",
              m_p6["placement"]["label"])

    # apply 之前用全新连接重建同一计划（此刻最新版本仍是 v2）：重启可核对
    with Store(str(DB_PATH)) as store:
        plan_restart = api.build_plan(store, ARTICLE_ID)
        chk.check("全新连接重建计划与新进程 CLI 计数一致（重启可核对）",
                  plan_restart["counts"] == plan["counts"],
                  f"{plan_restart['counts']} vs {plan['counts']}")

    chk.section("G. 应用计划并核对合并稿 v3 正文")
    applied = cli_json(DB_PATH, "apply-plan", ARTICLE_ID)
    chk.check("apply-plan 生成新版本 art-autumn-v3",
              applied["new_version_id"] == "art-autumn-v3", applied["new_version_id"])
    chk.check("应用 4 处、跳过 3 处",
              len(applied["applied"]) == 4 and len(applied["skipped"]) == 3,
              f"applied={len(applied['applied'])} skipped={len(applied['skipped'])}")

    v3 = cli_json(DB_PATH, "version", "art-autumn-v3")
    texts = {p["pid"]: p["text"] for p in v3["paragraphs"]}
    ords = {p["pid"]: p["ord"] for p in v3["paragraphs"]}
    chk.check("v3 p1 已采用两人一致修改（掠过→吹过）",
              texts.get("p1") == "九月的风吹过操场，带着桂花的香气。", texts.get("p1"))
    chk.check("v3 p2 已按第三次裁决采用乙的一词之改（准时→如期）",
              texts.get("p2") == "运动会在周五下午如期开始。各班同学排着整齐的队伍，口号声响彻校园。",
              texts.get("p2"))
    chk.check("v3 p4 同时应用甲的插入与乙的改词",
              texts.get("p4") == "看台上的欢呼声一浪高过一浪。班长小林忙着给运动员递水和毛巾，嗓子都喊得沙哑。",
              texts.get("p4"))
    chk.check("v3 p3 保留 v2 改写文本，未硬合 p3 裁决",
              "像风一样冲了出去" in texts.get("p3", "") and "像一阵风" not in texts.get("p3", ""),
              texts.get("p3"))
    chk.check("v3 p5 保留 v2 的“落日”，未硬合 p5 竞态裁决",
              texts.get("p5", "").startswith("落日") and "夕阳" not in texts.get("p5", ""),
              texts.get("p5"))
    chk.check("v3 结尾仍为 v2 调序（p7 在 ord5、p6 在 ord6），p6 改词未应用",
              ords.get("p7") == 5 and ords.get("p6") == 6
              and "秋风里" in texts.get("p6", "") and "秋风中" not in texts.get("p6", ""),
              f"ords={ords} p6={texts.get('p6')}")

    audits = cli_json(DB_PATH, "applied", "--article", ARTICLE_ID)
    chk.check("留痕 8 条（4 applied + 3 skipped + 1 note），重启可查",
              len(audits) == 8
              and sum(1 for a in audits if a["status"] == "applied") == 4
              and sum(1 for a in audits if a["status"].startswith("skipped")) == 3
              and sum(1 for a in audits if a["status"] == "note_only") == 1,
              str([(a["item_key"], a["status"]) for a in audits]))

    # apply 之后再开全新连接（模拟再次重启）：已应用的 4 项由留痕认出，
    # 不会因为默认目标变成 v3 而被误报成锚点冲突或重复应用
    with Store(str(DB_PATH)) as store:
        plan_after = api.build_plan(store, ARTICLE_ID)
        chk.check("重启后重看计划：4 项标记 already_applied、当前可应用归零",
                  plan_after["counts"]["already_applied"] == 4
                  and plan_after["counts"]["applicable"] == 0
                  and len(plan_after["already_applied"]) == 4,
                  str(plan_after["counts"]))

    return plan


def origin_label(item: dict) -> str:
    if item.get("decision_origin") == "arbiter":
        return "第三次裁决"
    if item.get("provenance") == "both":
        return "两份审校一致意见"
    if item.get("provenance") == "reviewer-a":
        return "来自两份意见体系中的审校甲（单份）"
    if item.get("provenance") == "reviewer-b":
        return "来自两份意见体系中的审校乙（单份）"
    return str(item.get("provenance", ""))


def print_final_answer(plan: dict, race: dict) -> None:
    print("\n" + "★" * 74)
    print("  最终结论：哪几处可以一起应用，以及每项决定的来源")
    print("★" * 74)
    print(f"\n  样例库：{DB_PATH}（WAL/SQLite，关闭进程后数据保留）")
    print(f"  并发竞态片段 p5 获胜者：{race.get('p5_winner_actor')} "
          f"选择 {race.get('p5_winner_choice')}（该结果已落库并通过重启读取）\n")
    print("  【可以一起应用 → 已生成 art-autumn-v3】")
    for i, item in enumerate(plan["applicable"], 1):
        print(f"   {i}. 段落 {item['pid']}｜来源：{origin_label(item)}")
        print(f"      {item['provenance_text']}")
        print(f"      改动：{item['change_desc']}")
    print("\n  【单列给编辑，未自动合并】")
    for item in plan["manual"]:
        print(f"   - 段落 {item['pid']} [{item['placement']['code']}]｜来源：{origin_label(item)}")
        print(f"     {item['provenance_text']}")
        print(f"     原因：{item['placement']['label']}")
    print("\n  【批注，不改正文】")
    for item in plan["notes"]:
        print(f"   - 段落 {item['pid']}｜{item['provenance_text']}：{item['note']}")
    print("\n  " + plan["conclusion"])
    print("★" * 74 + "\n")


def main() -> int:
    chk = Checker()
    phase_privacy(chk)
    phase_seed(chk)
    race = phase_concurrency(chk)
    phase_adjudicate_scripted(chk, race)
    plan = phase_restart_plan_and_apply(chk)
    if plan:
        print_final_answer(plan, race)

    print("\n" + "=" * 74)
    print(f"核对结果：通过 {chk.passed} 项检查"
          + (f"，失败 {len(chk.failures)} 项" if chk.failures else "，全部通过 ✅"))
    for name, detail in chk.failures:
        print(f"  FAILED: {name} :: {detail}")
    print("=" * 74)
    print(f"可继续手工核对：\n  python3 -m journal_review.cli plan {ARTICLE_ID} --db {DB_PATH}")
    print(f"  python3 -m journal_review.cli version art-autumn-v3 --db {DB_PATH}")
    print(f"  sqlite3 {DB_PATH} 'select fragment_id,status,decided_by from fragments;'")
    return 1 if chk.failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
