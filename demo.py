"""端到端演示: python3 demo.py

覆盖题面关键场景:
1. 预设空位 → 自动晋级, 空位来源可查
2. 录入前的三种状态 (能打 / 等上一轮 / 已有结果)
3. 示例甲胜乙、丙胜丁 → 最后一轮甲对丙; 更正为乙胜后 → 乙对丙
4. 最后一轮已上报时, 第一次更正被挡住; 撤回后 → 乙对丙
"""

from __future__ import annotations

import tempfile

from tournament.store import Store, TournamentError


def show(store, tid, label):
    bracket = store.get_bracket(tid)
    print(f"--- {label} (version={bracket['bracket_version']}) ---")
    for match in bracket["matches"]:
        teams = " vs ".join(t or "·" for t in match["teams"])
        score = match["result"]
        score_text = (
            f"  {score['score_a']}:{score['score_b']} ({score['kind']})"
            if score
            else ""
        )
        print(f"  {match['match']:<9} {teams:<12} [{match['status']}]{score_text}")
    print()


def scenario_bye(tmp):
    print("== 场景一: 预设空位自动晋级 ==")
    store = Store(f"{tmp}/bye.sqlite3")
    tid = store.create_tournament("空位示例", ["甲", "乙", "丙", None])["tournament_id"]
    show(store, tid, "丙的对手是空位, sf2 记为 bye")
    final = store.get_match(tid, "final")
    print("final 的 b 侧来源:", final["slots"]["b"]["origin"], "\n")
    print("空位晋级记录:", store.list_byes(tid), "\n")


def scenario_status(tmp):
    print("== 场景二: 录入前的三种状态 ==")
    store = Store(f"{tmp}/status.sqlite3")
    tid = store.create_tournament("状态示例", ["甲", "乙", "丙", "丁"])["tournament_id"]
    print("sf1   :", store.get_match(tid, "sf1")["status"])
    print("final :", store.get_match(tid, "final")["status"],
          store.get_match(tid, "final")["status_detail"])
    store.report_result(tid, "sf1", 21, 10)
    print("sf1 录入后:", store.get_match(tid, "sf1")["status"], "\n")


def new_full_tournament(path):
    store = Store(path)
    tid = store.create_tournament("示例赛", ["甲", "乙", "丙", "丁"])["tournament_id"]
    store.report_result(tid, "sf1", 21, 10)  # 甲胜乙
    store.report_result(tid, "sf2", 21, 10)  # 丙胜丁
    return store, tid


def scenario_correct_unblocked(tmp):
    print("== 场景三: 最后一轮未定, 更正后签表直接换队 ==")
    store, tid = new_full_tournament(f"{tmp}/unblocked.sqlite3")
    show(store, tid, "甲胜乙、丙胜丁 → 最后一轮甲对丙")
    plan = store.plan_correction(tid, "sf1", 10, 21)  # 改成乙胜
    print("会换队的后续场次:", [(d["match"], d["new_teams"]) for d in plan["downstream"]])
    store.correct_result(tid, "sf1", 10, 21, expected_version=plan["bracket_version"])
    show(store, tid, "更正为乙胜后 → 最后一轮乙对丙 (符合题面第 5 条)")

    # 重启后仍是这份签表, 且能查到更正记录
    reopened = Store(f"{tmp}/unblocked.sqlite3")
    final = reopened.get_match(tid, "final")
    print("重启后 final:", final["teams"])
    print("更正记录:", reopened.list_corrections(tid), "\n")


def scenario_correct_blocked(tmp):
    print("== 场景四: 最后一轮已上报, 第一次更正被挡住 ==")
    store, tid = new_full_tournament(f"{tmp}/blocked.sqlite3")
    store.report_result(tid, "final", 21, 15)  # 甲对丙已上报
    try:
        store.correct_result(
            tid, "sf1", 10, 21,
            expected_version=store.get_bracket(tid)["bracket_version"],
        )
    except TournamentError as exc:
        print(f"第一次更正被挡住: {exc.code}")
        print("需先人工撤回:", exc.details["locked_results"], "\n")

    store.retract_result(tid, "final")
    store.correct_result(
        tid, "sf1", 10, 21,
        expected_version=store.get_bracket(tid)["bracket_version"],
    )
    show(store, tid, "撤回最后一轮结果后再更正 → 最后一轮乙对丙")


def main():
    with tempfile.TemporaryDirectory() as tmp:
        scenario_bye(tmp)
        scenario_status(tmp)
        scenario_correct_unblocked(tmp)
        scenario_correct_blocked(tmp)


if __name__ == "__main__":
    main()
