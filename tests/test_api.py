"""端到端测试：真实拉起 HTTP 服务，覆盖题目全部五条要求。

只用标准库。运行：
    python3 -I tests/test_api.py
脚本会自己启动/重启服务，用临时目录里的 SQLite，跑完自动清理。
"""
from __future__ import annotations

import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]

PASS = 0
FAIL = 0


def check(name: str, cond: bool, detail: str = "") -> None:
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f"  ✓ {name}")
    else:
        FAIL += 1
        print(f"  ✗ {name}  {detail}")


def wait_port(port: int, timeout: float = 10.0) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        with socket.socket() as s:
            if s.connect_ex(("127.0.0.1", port)) == 0:
                return
        time.sleep(0.1)
    raise RuntimeError(f"端口 {port} 一直没起来")


class Client:
    def __init__(self, base: str):
        self.base = base

    def request(self, method: str, path: str, body: dict | None = None,
                headers: dict | None = None, expect_error: bool = False):
        data = None
        hdrs = {"Accept": "application/json"}
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            hdrs["Content-Type"] = "application/json; charset=utf-8"
        if headers:
            hdrs.update(headers)
        req = urllib.request.Request(self.base + path, data=data, headers=hdrs, method=method)
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            payload = json.loads(exc.read().decode("utf-8"))
            if expect_error:
                return exc.code, payload
            raise AssertionError(f"{method} {path} 意外失败 {exc.code}: {payload}") from None


def start_server(db_dir: str, port: int, preset: str = "four") -> subprocess.Popen:
    env = dict(os.environ, DB_PATH=f"{db_dir}/bracket.db", PORT=str(port),
               BRACKET_PRESET=preset, PYTHONPATH=str(REPO_ROOT))
    proc = subprocess.Popen(
        [sys.executable, "-P", "-m", "app"],
        cwd=REPO_ROOT, env=env,
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
    )
    wait_port(port)
    return proc


def main() -> int:
    tmp = tempfile.mkdtemp(prefix="bracket-test-")
    port = 8765
    base = f"http://127.0.0.1:{port}"
    proc = start_server(tmp, port)
    c = Client(base)

    try:
        # ============ 要求2：录入前核对身份，三种状态 ============
        print("\n[要求2] 录入前身份核对（能打 / 等上一轮 / 已有结果）")
        st, body = c.request("GET", "/matches/final/entry-check")
        check("决胜场初始 waiting（等上一轮）", body["status"] == "waiting", str(body))
        st, body = c.request("GET", "/matches/sf1/entry-check")
        check("首轮 sf1 初始 ready（能打）", body["status"] == "ready", str(body))
        check("ready 时给出两队身份",
              {t["name"] for t in body["identities"].values()} == {"麒麟", "白泽"})

        # 身份不符要拒绝
        st, err = c.request("POST", "/matches/sf1/results",
                            {"winner_team_id": "t_bifang", "loser_team_id": "t_baize"},
                            expect_error=True)
        check("身份不符拒绝录入 409 IDENTITY_MISMATCH",
              st == 409 and err["error"]["code"] == "IDENTITY_MISMATCH", str(err))

        # 录入：甲(麒麟)胜乙(白泽)；丙(毕方)胜丁(重明)，后者首次就带幂等键
        c.request("POST", "/matches/sf1/results",
                  {"winner_team_id": "t_qilin", "loser_team_id": "t_baize",
                   "winner_score": 2, "loser_score": 1})
        st, body = c.request("POST", "/matches/sf2/results",
                             {"winner_team_id": "t_bifang", "loser_team_id": "t_chongming",
                              "winner_score": 3, "loser_score": 0},
                             headers={"Idempotency-Key": "key-abc"})
        check("幂等键首次提交正常写入", body["replayed"] is False)
        st, body = c.request("POST", "/matches/sf2/results",
                             {"winner_team_id": "t_bifang", "loser_team_id": "t_chongming",
                              "winner_score": 3, "loser_score": 0},
                             headers={"Idempotency-Key": "key-abc"})
        check("同幂等键再发返回既有记录", body["replayed"] is True, str(body))
        st, body = c.request("POST", "/matches/sf1/results",
                             {"winner_team_id": "t_qilin", "loser_team_id": "t_baize",
                              "winner_score": 2, "loser_score": 1})
        check("不带键的相同结果重复提交也只保留一份", body["replayed"] is True, str(body))
        # 不同结果重复打同一场要被拒绝
        st, err = c.request("POST", "/matches/sf1/results",
                            {"winner_team_id": "t_baize", "loser_team_id": "t_qilin"},
                            expect_error=True)
        check("不同结果重复录入被拒 MATCH_DECIDED",
              err["error"]["code"] == "MATCH_DECIDED", str(err))
        st, snap = c.request("GET", "/bracket")
        active_results = [m for m in snap["matches"] if m.get("result")]
        check("每场只有一份有效成绩（共2场已赛）", len(active_results) == 2,
              f"实际 {len(active_results)} 场")

        # 下一轮身份解析
        st, final = c.request("GET", "/matches/final")
        names = {final["slot_a"]["team"]["name"], final["slot_b"]["team"]["name"]}
        check("决胜场解析为 麒麟 vs 毕方", names == {"麒麟", "毕方"}, str(names))
        st, third = c.request("GET", "/matches/third")
        names = {third["slot_a"]["team"]["name"], third["slot_b"]["team"]["name"]}
        check("名次场解析为 白泽 vs 重明", names == {"白泽", "重明"}, str(names))

        # ============ 要求5+3：更正预览，下游已出结果时挡住 ============
        print("\n[要求5/3] 更正链路：乙胜甲，决胜场已报结果先挡住，撤回后才能换队")
        st, preview = c.request("POST", "/matches/sf1/corrections/preview",
                                {"new_winner_team_id": "t_baize",
                                 "new_loser_team_id": "t_qilin"})
        check("预览列出受影响下游（final + third）",
              {d["match_id"] for d in preview["downstream_changes"]} == {"final", "third"},
              str(preview["downstream_changes"]))
        final_change = next(d for d in preview["downstream_changes"]
                            if d["match_id"] == "final")
        check("预览指出 final 应换成 白泽",
              final_change["proposed_team"]["name"] == "白泽")
        check("下游尚无结果时 can_apply=True", preview["can_apply"] is True)

        # 给决胜场上报结果（甲对丙）
        st, body = c.request("GET", "/bracket")
        version = body["bracket_version"]
        c.request("POST", "/matches/final/results",
                  {"winner_team_id": "t_qilin", "loser_team_id": "t_bifang",
                   "winner_score": 1, "loser_score": 0})

        st, blocked = c.request("POST", "/matches/sf1/corrections/preview",
                                {"new_winner_team_id": "t_baize",
                                 "new_loser_team_id": "t_qilin"})
        check("final 出结果后预览出现 blocked_by",
              [b["match_id"] for b in blocked["blocked_by"]] == ["final"],
              str(blocked["blocked_by"]))
        check("此时 can_apply=False", blocked["can_apply"] is False)

        # 第一次更正必须被挡住
        st, err = c.request("POST", "/matches/sf1/corrections",
                            {"new_winner_team_id": "t_baize",
                             "new_loser_team_id": "t_qilin",
                             "expected_version": blocked["bracket_version"]},
                            expect_error=True)
        check("更正被挡 409 CORRECTION_BLOCKED，并指出要撤回的结果",
              err["error"]["code"] == "CORRECTION_BLOCKED"
              and err["error"]["blocked_by"][0]["match_id"] == "final", str(err))

        # 撤回最后一轮结果
        st, wd = c.request("DELETE", "/matches/final/results")
        check("决胜场结果撤回成功", wd["withdrawn_result_id"] >= 1)
        st, final = c.request("GET", "/matches/final")
        check("撤回后决胜场暂无成绩", "result" not in final)

        # 现在可以更正
        st, body = c.request("GET", "/bracket")
        version_before = body["bracket_version"]
        st, applied = c.request("POST", "/matches/sf1/corrections",
                                {"new_winner_team_id": "t_baize",
                                 "new_loser_team_id": "t_qilin",
                                 "expected_version": version_before,
                                 "note": "比分补录更正：乙胜甲"})
        check("更正成功，版本号 +1",
              applied["applied"] and applied["after_version"] == version_before + 1,
              str(applied))

        st, final = c.request("GET", "/matches/final")
        names = {final["slot_a"]["team"]["name"], final["slot_b"]["team"]["name"]}
        check("更正后决胜场应为 白泽 vs 毕方（乙对丙）",
              names == {"白泽", "毕方"}, str(names))
        st, third = c.request("GET", "/matches/third")
        names = {third["slot_a"]["team"]["name"], third["slot_b"]["team"]["name"]}
        check("更正后名次场应为 麒麟 vs 重明",
              names == {"麒麟", "重明"}, str(names))

        # 成绩仍贴在实际队伍上：sf1 的新成绩是白泽
        st, sf1 = c.request("GET", "/matches/sf1")
        check("sf1 成绩贴在实际胜者白泽身上",
              sf1["result"]["winner"]["name"] == "白泽"
              and sf1["result"]["loser"]["name"] == "麒麟")
        # 已撤回的 final 旧成绩仍可在快照审计里查到，且队是麒麟/毕方
        st, snap = c.request("GET", "/bracket")
        withdrawn = snap["withdrawn_results"]
        check("撤回记录保留且仍指向实际队伍",
              len(withdrawn) == 1
              and withdrawn[0]["winner_team_id"] == "t_qilin"
              and withdrawn[0]["loser_team_id"] == "t_bifang", str(withdrawn))

        # ============ 要求4：并发更正冲突 ============
        print("\n[要求4] 两人几乎同时更正同一场，基于旧签表的一方冲突")
        st, snap = c.request("GET", "/bracket")
        stale_version = snap["bracket_version"]
        # 先做一次成功更正（白泽 -> 改回麒麟胜），推进版本
        c.request("POST", "/matches/sf1/corrections",
                  {"new_winner_team_id": "t_qilin", "new_loser_team_id": "t_baize",
                   "expected_version": stale_version})
        st, err = c.request("POST", "/matches/sf1/corrections",
                            {"new_winner_team_id": "t_baize",
                             "new_loser_team_id": "t_qilin",
                             "expected_version": stale_version},
                            expect_error=True)
        check("旧版本更正返回 409 VERSION_CONFLICT",
              err["error"]["code"] == "VERSION_CONFLICT", str(err))

        # 真正的“同时”发两个请求，都基于同一版本
        st, snap = c.request("GET", "/bracket")
        v = snap["bracket_version"]
        results: list = []
        barrier = threading.Barrier(2)

        def concurrent_correction(winner: str, loser: str):
            barrier.wait()
            # 200 与预期内的 409 都算正常返回，统一用 expect_error 接住
            st, payload = c.request(
                "POST", "/matches/sf1/corrections",
                {"new_winner_team_id": winner, "new_loser_team_id": loser,
                 "expected_version": v}, expect_error=True)
            results.append((st, payload))

        t1 = threading.Thread(target=concurrent_correction,
                              args=("t_baize", "t_qilin"))
        t2 = threading.Thread(target=concurrent_correction,
                              args=("t_baize", "t_qilin"))
        t1.start(); t2.start(); t1.join(); t2.join()
        codes = sorted(r[0] for r in results)
        check("并发同版本更正：一个 200 一个 409", codes == [200, 409], str(codes))
        check("冲突方错误码 VERSION_CONFLICT",
              any(r[0] == 409 and r[1]["error"]["code"] == "VERSION_CONFLICT" for r in results))

        # 缺版本号
        st, err = c.request("POST", "/matches/sf1/corrections",
                            {"new_winner_team_id": "t_baize",
                             "new_loser_team_id": "t_qilin"},
                            expect_error=True)
        check("不带 expected_version 返回 428", st == 428, str(err))

        # ============ 要求4：重启后状态完整 ============
        print("\n[要求4] 重启服务：签表、更正记录、成绩归属都还在")
        proc.terminate(); proc.wait(timeout=10)
        proc = start_server(tmp, port)
        st, snap = c.request("GET", "/bracket")
        check("重启后仍能查到当前签表", len(snap["matches"]) == 4)
        check("重启后更正记录仍在（至少3条）",
              len(snap["corrections"]) >= 3, f"实际 {len(snap['corrections'])} 条")
        sf1 = next(m for m in snap["matches"] if m["id"] == "sf1")
        check("重启后 sf1 成绩仍贴在实际队伍上",
              sf1["result"]["winner"]["id"] in ("t_baize", "t_qilin"))
        check("重启后版本号延续而非重置", snap["bracket_version"] >= 5,
              f"version={snap['bracket_version']}")

        # ============ 要求1：空位预设、只生效一次、来源可查 ============
        print("\n[要求1] 空位预设：规则只生效一次，来源链可查")
        proc.terminate(); proc.wait(timeout=10)
        shutil.rmtree(tmp)
        os.makedirs(tmp)
        proc = start_server(tmp, port, preset="bye")
        st, byes = c.request("GET", "/byes")
        check("bye 预设查出 1 个待生效空位（sf2/b）",
              len(byes["available"]) == 1
              and byes["available"][0]["match_id"] == "sf2"
              and byes["available"][0]["empty_slot"] == "b", str(byes))

        st, prov = c.request("GET", "/matches/sf2/slots/b/provenance")
        check("空位来源链标注 empty/预设空位",
              prov["state"] == "empty"
              and any(node.get("kind") == "empty" for node in prov["trail"]), str(prov))

        # sf1 还没打，final 应 waiting
        st, body = c.request("GET", "/matches/final/entry-check")
        check("首轮未完成时决胜场 waiting", body["status"] == "waiting")

        st, bye1 = c.request("POST", "/matches/sf2/bye")
        check("空位生效：毕方不战晋级",
              bye1["bye_event"]["source_team"]["name"] == "毕方", str(bye1))
        st, bye2 = c.request("POST", "/matches/sf2/bye")
        check("再次生效幂等返回 replayed=True", bye2["replayed"] is True, str(bye2))
        st, byes = c.request("GET", "/byes")
        check("空位已计入 consumed，available 清空",
              len(byes["consumed"]) == 1 and not byes["available"])

        # 轮空后 final 的 b 槽通过来源链能查到来自 bye 事件
        st, prov = c.request("GET", "/matches/final/slots/b/provenance")
        kinds = [node.get("kind") for node in prov["trail"]]
        check("决赛 b 槽来源链含 bye 事件与毕方",
              "bye" in kinds and prov["team"]["name"] == "毕方", str(prov))

        # 名次场 b 槽：sf2 没有败者，应为 empty 且来源说明清楚
        st, prov = c.request("GET", "/matches/third/slots/b/provenance")
        check("名次场 b 槽为空（轮空无败者），来源可查",
              prov["state"] == "empty"
              and any("没有败者" in node.get("reason", "") for node in prov["trail"]),
              str(prov))
        st, body = c.request("GET", "/matches/third/entry-check")
        check("名次场因空槽不能录入（waiting）", body["status"] == "waiting")

        # 轮空场不接受比分
        st, err = c.request("POST", "/matches/sf2/results",
                            {"winner_team_id": "t_bifang", "loser_team_id": "t_qilin"},
                            expect_error=True)
        check("轮空场拒绝比分录入", err["error"]["code"] == "MATCH_DECIDED", str(err))

        # 打完 sf1 后决赛 ready
        c.request("POST", "/matches/sf1/results",
                  {"winner_team_id": "t_qilin", "loser_team_id": "t_baize"})
        st, body = c.request("GET", "/matches/final/entry-check")
        check("首轮齐了以后决赛 ready",
              body["status"] == "ready"
              and {t["name"] for t in body["identities"].values()} == {"麒麟", "毕方"},
              str(body))

    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
        shutil.rmtree(tmp, ignore_errors=True)

    print(f"\n结果：{PASS} 通过 / {FAIL} 失败")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
