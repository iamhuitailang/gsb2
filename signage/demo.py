"""一键演示：在本机用三个虚拟屏幕复现“有人中途掉线”的完整处理。

运行：
    python -m signage.demo                 # 全新跑完整脚本（约 8 秒）
    python -m signage.demo --data DIR      # 指定状态/日志目录

脚本会真实启动两个服务进程（中间 kill 掉第一个模拟崩溃/重启），
所有回执都通过 samples/receipts 下的样例文件经 HTTP 回执接口送入，
最后核对三台屏幕的实际版本并输出逐条断言结果。
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Optional

from . import replay

REPO_ROOT = Path(__file__).resolve().parent.parent
SAMPLE_DIR = REPO_ROOT / "samples" / "receipts"
DEFAULT_DATA_DIR = REPO_ROOT / ".demo-data"

# 固定操作 id，使样例文件可以静态引用、重启后原样补送。
OP_DELAY_S1 = "op-demo-delay-s1"
OP_B1_S1 = "op-b1-s1"
OP_B1_S2 = "op-b1-s2"
OP_B1_S3 = "op-b1-s3"
OP_B2_S2 = "op-b2-s2"
OP_B2_S3 = "op-b2-s3"
OP_RESTART_S3 = "op-restart-s3"
OP_GATE_BLOCKED = "op-gate-blocked"

EXPECTED_FINAL = {"S1": "v3", "S2": "v2", "S3": "v1"}
VERSION_NAMES = {
    "v1": "欢迎画面 · WELCOME",
    "v2": "楼层导览 · GUIDE",
    "v3": "周末活动版 · EVENT",
}


# ---------------------------------------------------------------- HTTP 小工具
def http_request(method: str, url: str, body: Optional[dict] = None,
                 timeout: float = 10.0) -> tuple[int, dict[str, Any]]:
    data = None
    headers = {"Accept": "application/json"}
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json; charset=utf-8"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            return exc.code, json.loads(raw)
        except json.JSONDecodeError:
            return exc.code, {"error": {"message": raw}}


def wait_health(base: str, timeout: float = 20.0) -> None:
    deadline = time.monotonic() + timeout
    last_err = ""
    while time.monotonic() < deadline:
        try:
            status, payload = http_request("GET", base + "/api/health", timeout=2)
            if status == 200 and payload.get("ok"):
                return
        except Exception as exc:  # 进程还没起来
            last_err = str(exc)
        time.sleep(0.15)
    raise RuntimeError(f"服务在 {timeout}s 内未就绪: {last_err}")


def free_port() -> int:
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]
    finally:
        sock.close()


def get_state(base: str) -> dict[str, Any]:
    status, payload = http_request("GET", base + "/api/state")
    if status != 200:
        raise RuntimeError(f"获取状态失败 HTTP {status}: {payload}")
    return payload


def get_screen(base: str, sid: str) -> dict[str, Any]:
    return get_state(base)["screens"][sid]


def wait_op_terminal(base: str, op_id: str, timeout: float = 8.0
                     ) -> dict[str, Any]:
    deadline = time.monotonic() + timeout
    op: dict[str, Any] = {}
    while time.monotonic() < deadline:
        state = get_state(base)
        op = state["operations"].get(op_id, {})
        if op.get("status") in ("succeeded", "failed"):
            return op
        time.sleep(0.05)
    return op


def post_sample_now(base: str, filename: str,
                     variables: Optional[dict[str, str]] = None
                     ) -> tuple[int, dict[str, Any]]:
    receipt = replay.render_sample(SAMPLE_DIR / filename, variables)
    return replay.post_receipt(base, receipt)


def schedule_sample(base: str, filename: str) -> threading.Thread:
    """按样例信封里的 delay_ms 延迟回放（在独立线程中发 HTTP）。"""
    sample = replay.load_sample(SAMPLE_DIR / filename)
    receipt = replay.extract_receipt(sample)
    receipt = replay.render_template(receipt, replay.build_variables())
    delay_s = max(0.0, float(sample.get("delay_ms", 0)) / 1000.0)

    def _job() -> None:
        time.sleep(delay_s)
        try:
            replay.post_receipt(base, receipt)
        except Exception as exc:  # 记录到 stderr，主线程的状态轮询会暴露失败
            print(f"[demo] 延迟样例 {filename} 回放异常: {exc}", file=sys.stderr, flush=True)

    thread = threading.Thread(target=_job, name=f"sample-{filename}", daemon=True)
    thread.start()
    return thread


# ---------------------------------------------------------------- 进程管理
def start_server(data_dir: Path, port: int, log_name: str
                 ) -> tuple[subprocess.Popen, Any]:
    state_file = data_dir / "state.json"
    log_path = data_dir / log_name
    logf = log_path.open("wb")
    root = str(REPO_ROOT)
    env = os.environ.copy()
    env["PYTHONPATH"] = root + (os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
    proc = subprocess.Popen(
        [sys.executable, "-m", "signage.server",
         "--state", str(state_file), "--host", "127.0.0.1", "--port", str(port)],
        cwd=str(REPO_ROOT), env=env, stdout=logf, stderr=subprocess.STDOUT,
    )
    base = f"http://127.0.0.1:{port}"
    try:
        wait_health(base)
    except Exception:
        logf.close()
        raise
    return proc, logf


def kill_server(proc: subprocess.Popen, logf: Any) -> None:
    proc.kill()  # 直接杀死，模拟进程崩溃 / 中途掉线后的重启
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
    logf.close()


# ---------------------------------------------------------------- 报告
class Report:
    def __init__(self) -> None:
        self.checks: list[dict[str, Any]] = []
        self.failures = 0

    def check(self, name: str, ok: bool, detail: str = "") -> bool:
        self.checks.append({"name": name, "ok": bool(ok), "detail": detail})
        mark = "✅ PASS" if ok else "❌ FAIL"
        line = f"  {mark}  {name}"
        if detail and (not ok or os.environ.get("DEMO_VERBOSE")):
            line += f"\n         {detail}"
        print(line, flush=True)
        if not ok:
            self.failures += 1
        return bool(ok)

    def section(self, title: str) -> None:
        print()
        print("=" * 72)
        print(title)
        print("=" * 72, flush=True)


def print_screen_table(state: dict[str, Any], title: str) -> None:
    print(f"\n  {title}")
    print(f"  {'屏幕':<6}{'名称':<12}{'实际版本':<8}{'当前状态':<14}{'上次确认时间'}")
    for sid in sorted(state["screens"]):
        s = state["screens"][sid]
        active = s.get("active_op_id")
        op = state["operations"].get(active) if active else None
        status_txt = f"等待回执({active})" if op and op["status"] == "pending" else "空闲"
        print(f"  {sid:<6}{s['name']:<12}{s['actual_version']:<8}"
              f"{status_txt:<14}{s.get('last_confirmed_at') or '—'}")


# ---------------------------------------------------------------- 主流程
def run(data_dir: Path) -> int:
    report = Report()
    if data_dir.exists():
        shutil.rmtree(data_dir)
    data_dir.mkdir(parents=True)

    port1 = free_port()
    base1 = f"http://127.0.0.1:{port1}"
    print(f"[demo] 仓库根: {REPO_ROOT}")
    print(f"[demo] 数据目录: {data_dir}")
    print(f"[demo] 启动第一个控制服务: {base1}")
    proc1, log1 = start_server(data_dir, port1, "server-1.log")
    try:
        # ------------------------------------------------ 0. 预置核对
        report.section("场景 0｜预置三台虚拟屏 + 两个已确认版本")
        state = get_state(base1)
        report.check("预置屏幕为 S1/S2/S3",
                     set(state["screens"]) == {"S1", "S2", "S3"},
                     str(sorted(state["screens"])))
        confirmed = {v["id"]: v for v in state["versions"].values() if v["confirmed"]}
        report.check("预置两个已确认版本 v1/v2", set(confirmed) == {"v1", "v2"},
                     str(sorted(confirmed)))
        report.check("三台屏幕初始实际版本均为 v1",
                     all(s["actual_version"] == "v1" for s in state["screens"].values()))
        print_screen_table(state, "初始状态：")

        # ------------------------------------------------ 1. 确认画面闸门
        report.section("场景 1｜确认画面接口与“营业中只切校对过的画面”闸门")
        st, payload = http_request("POST", base1 + "/api/versions",
                                   {"id": "v4-draft", "name": "春季活动版（待校对）",
                                    "artwork": "spring_v4.png"})
        report.check("可登记待校对画面 v4-draft", st == 201 and payload["version"]["confirmed"] is False,
                      f"HTTP {st} {payload}")

        st, payload = http_request(
            "POST", f"{base1}/api/screens/S1/switch",
            {"target_version": "v4-draft", "op_id": OP_GATE_BLOCKED})
        blocked = st == 409 and payload.get("error", {}).get("code") == "VERSION_NOT_CONFIRMED"
        report.check("未确认版本发起切换被拒 (409 VERSION_NOT_CONFIRMED)", blocked,
                     f"HTTP {st} {payload}")
        state = get_state(base1)
        report.check("被拒切换不产生操作记录", OP_GATE_BLOCKED not in state["operations"])

        st, payload = http_request(
            "POST", f"{base1}/api/versions/v3/confirm",
            {"name": VERSION_NAMES["v3"], "artwork": "event_v3.png",
             "checksum": "sha256:demo-event-v3"})
        report.check("确认（校对通过）v3 成功",
                     st == 200 and payload["version"]["confirmed"] is True
                     and payload["version"]["confirmed_at"], f"HTTP {st} {payload}")

        # ------------------------------------------------ 2. 延迟回应 + 幂等
        report.section("场景 2｜延迟回应：切换后先等待，回执配对成功才落账；重复回执不增记录")
        t_start = time.monotonic()
        st, payload = http_request("POST", f"{base1}/api/screens/S1/switch",
                                   {"target_version": "v2", "op_id": OP_DELAY_S1})
        report.check("S1 -> v2 切换已受理 (202 pending)",
                     st == 202 and payload["operation"]["status"] == "pending",
                     f"HTTP {st} {payload}")
        state = get_state(base1)
        s1 = state["screens"]["S1"]
        report.check("发出后立即查询：S1 仍显示 v1、操作处于等待回应",
                     s1["actual_version"] == "v1" and s1["active_op_id"] == OP_DELAY_S1,
                     f"actual={s1['actual_version']}, active={s1['active_op_id']}")

        schedule_sample(base1, "delay_s1_v2.json")  # 样例自带 delay_ms=1400
        op = wait_op_terminal(base1, OP_DELAY_S1, timeout=8)
        elapsed = time.monotonic() - t_start
        report.check(f"延迟回执到达后操作成功（实测 {elapsed:.1f}s，样例延迟 1.4s）",
                     op.get("status") == "succeeded" and elapsed >= 1.2,
                     f"op={op.get('status')} elapsed={elapsed:.2f}")
        state = get_state(base1)
        s1 = state["screens"]["S1"]
        report.check("S1 实际版本变为 v2，且查到上次确认时间",
                     s1["actual_version"] == "v2" and bool(s1["last_confirmed_at"]),
                     f"actual={s1['actual_version']} last_confirmed_at={s1['last_confirmed_at']}")
        lc_before = s1["last_confirmed_at"]
        events_before = len(state["events"])
        receipts_before = len(state["operations"][OP_DELAY_S1]["receipts"])

        st, dup = post_sample_now(base1, "delay_s1_v2.json")  # 同一 receipt_id 重放
        state = get_state(base1)
        report.check("重复回执返回 duplicate=true",
                     st == 200 and dup.get("duplicate") is True, f"HTTP {st} {dup}")
        report.check("重复回应不增加事件/回执记录，上次确认时间不变",
                     len(state["events"]) == events_before
                     and len(state["operations"][OP_DELAY_S1]["receipts"]) == receipts_before
                     and state["screens"]["S1"]["last_confirmed_at"] == lc_before,
                     f"events {events_before}->{len(state['events'])}")

        # ------------------------------------------------ 3. 两批交错 + 掉线重试
        report.section("场景 3｜两批切换交错：同屏互斥、异屏并行、S2 掉线后单独重试")
        # 第一批：三台不相交屏幕同时发起（互不阻塞）
        batch1 = [
            ("S1", "v3", OP_B1_S1, None),
            ("S2", "v2", OP_B1_S2, None),
            ("S3", "v2", OP_B1_S3, None),
        ]
        for sid, vid, oid, retry in batch1:
            st, payload = http_request("POST", f"{base1}/api/screens/{sid}/switch",
                                       {"target_version": vid, "op_id": oid,
                                        **({"retry_of": retry} if retry else {})})
            report.check(f"第一批 {sid} -> {vid} 受理", st == 202, f"HTTP {st} {payload}")

        # 同一屏幕并行第二个切换必须被拒
        st, busy = http_request("POST", f"{base1}/api/screens/S1/switch",
                                 {"target_version": "v2", "op_id": "op-busy-s1"})
        report.check("同屏并行切换被拒 (409 SCREEN_BUSY)",
                     st == 409 and busy.get("error", {}).get("code") == "SCREEN_BUSY"
                     and busy["error"].get("active_op_id") == OP_B1_S1,
                     f"HTTP {st} {busy}")

        # 屏幕不匹配的回执（回执写 S1，op 属于 S2）
        st, mm = post_sample_now(base1, "mismatch_screen.json")
        report.check("屏幕与操作不对应的回执被拒 (screen_mismatch)",
                     st == 200 and mm.get("verdict") == "screen_mismatch", f"HTTP {st} {mm}")
        state = get_state(base1)
        report.check("错配回执不影响 op-b1-s2（仍 pending）与 S2 版本（仍 v1）",
                     state["operations"][OP_B1_S2]["status"] == "pending"
                     and state["screens"]["S2"]["actual_version"] == "v1")

        # 第一批回执按样例时序交错到达：S3 快(0.5s)、S1 慢(2.2s)；S2 永不回应（掉线）
        schedule_sample(base1, "batch1_s3_v2.json")
        schedule_sample(base1, "batch1_s1_v3.json")

        op_s3 = wait_op_terminal(base1, OP_B1_S3, timeout=6)
        report.check("第一批 S3 先完成 -> v2",
                     op_s3.get("status") == "succeeded", f"op={op_s3.get('status')}")

        # 第二批：S3 已释放，立即对 S3 发起第二次切换（与第一批尚未完成的 S1 交错）
        st, payload = http_request("POST", f"{base1}/api/screens/S3/switch",
                                   {"target_version": "v3", "op_id": OP_B2_S3})
        report.check("第二批 S3 -> v3 受理（成功屏可发起下一次切换）",
                     st == 202 and payload["operation"]["status"] == "pending",
                     f"HTTP {st} {payload}")
        schedule_sample(base1, "batch2_s3_v3.json")

        # S2 中途掉线：看门狗/人工将其无回应操作判超时失败
        timeout_reason = "watchdog_timeout: display offline（显示端掉线，无回执）"
        st, to = http_request("POST", f"{base1}/api/operations/{OP_B1_S2}/timeout",
                              {"reason": timeout_reason})
        report.check("S2 无回应操作判超时失败",
                     st == 200 and to["operation"]["status"] == "failed"
                     and "watchdog_timeout" in to["operation"]["error"]
                     and "offline" in to["operation"]["error"], f"HTTP {st} {to}")
        state = get_state(base1)
        report.check("超时后 S2 锁释放、实际版本仍为 v1",
                     state["screens"]["S2"]["active_op_id"] is None
                     and state["screens"]["S2"]["actual_version"] == "v1")

        # 只重试失败的 S2，显式带 retry_of；S1/S3 成功的操作绝不重发
        st, payload = http_request("POST", f"{base1}/api/screens/S2/switch",
                                   {"target_version": "v2", "op_id": OP_B2_S2,
                                    "retry_of": OP_B1_S2})
        report.check("S2 单独重试受理且关联 retry_of",
                     st == 202 and payload["operation"].get("retry_of") == OP_B1_S2,
                     f"HTTP {st} {payload}")
        schedule_sample(base1, "retry_s2_v2.json")

        # 等待其余交错回执全部落地
        op_s2r = wait_op_terminal(base1, OP_B2_S2, timeout=6)
        op_s3b = wait_op_terminal(base1, OP_B2_S3, timeout=6)
        op_s1 = wait_op_terminal(base1, OP_B1_S1, timeout=7)
        report.check("S2 重试成功 -> v2", op_s2r.get("status") == "succeeded",
                     f"op={op_s2r.get('status')}")
        report.check("S3 第二批成功 -> v3", op_s3b.get("status") == "succeeded",
                     f"op={op_s3b.get('status')}")
        report.check("S1 慢速回执成功 -> v3", op_s1.get("status") == "succeeded",
                     f"op={op_s1.get('status')}")

        # 过期回应①：S2 旧失败操作的迟到 ACK（新 receipt_id）
        st, stale2 = post_sample_now(base1, "stale_s2_old_failed.json")
        report.check("S2 旧操作迟到回执判 stale_terminal 并忽略",
                     st == 200 and stale2.get("verdict") == "stale_terminal",
                     f"HTTP {st} {stale2}")
        # 过期回应②：S1 更早的 v2 操作在 S1 已到 v3 后才来回执，防回滚
        st, stale1 = post_sample_now(base1, "stale_s1_old_v2.json")
        report.check("S1 旧版本操作迟到回执判 stale_terminal（防回滚）",
                     st == 200 and stale1.get("verdict") == "stale_terminal",
                     f"HTTP {st} {stale1}")

        state = get_state(base1)
        report.check("过期回执后三台实际版本为 S1=v3 / S2=v2 / S3=v3（无回滚）",
                     state["screens"]["S1"]["actual_version"] == "v3"
                     and state["screens"]["S2"]["actual_version"] == "v2"
                     and state["screens"]["S3"]["actual_version"] == "v3",
                     json.dumps({k: v["actual_version"] for k, v in state["screens"].items()},
                                ensure_ascii=False))
        report.check("旧失败操作记录保留且标记 retried_by",
                     state["operations"][OP_B1_S2]["status"] == "failed"
                     and state["operations"][OP_B1_S2].get("retried_by") == OP_B2_S2)

        fleet = http_request("GET", base1 + "/api/sim/fleet")[1]
        cmd_counts = {s["screen_id"]: len(s["commands"]) for s in fleet["screens"]}
        report.check("虚拟屏实际收到的切换指令数 S1=2/S2=2(含重试)/S3=2，"
                     "成功屏幕未被重复切、被拒切换未下发",
                     cmd_counts == {"S1": 2, "S2": 2, "S3": 2}, str(cmd_counts))

        print_screen_table(state, "场景 3 结束时：")

        # ------------------------------------------------ 4. 重启后补回应
        report.section("场景 4｜进程重启：已回应/等待回应分别保留，重启后补送回执")
        st, payload = http_request("POST", f"{base1}/api/screens/S3/switch",
                                  {"target_version": "v1", "op_id": OP_RESTART_S3})
        report.check("重启前创建 S3 -> v1 等待操作", st == 202
                     and payload["operation"]["status"] == "pending", f"HTTP {st} {payload}")

        state_file = data_dir / "state.json"
        disk = json.loads(state_file.read_text(encoding="utf-8"))
        report.check("状态已落盘：磁盘上可见 pending 操作与历史终态操作",
                     disk["operations"].get(OP_RESTART_S3, {}).get("status") == "pending"
                     and disk["operations"].get(OP_B1_S1, {}).get("status") == "succeeded")
        pending_before = [oid for oid, op in disk["operations"].items()
                          if op["status"] == "pending"]
        report.check("重启前全局恰有 1 个等待回应操作", pending_before == [OP_RESTART_S3],
                     str(pending_before))
        s1_lc = get_state(base1)["screens"]["S1"]["last_confirmed_at"]

        print("[demo] 杀死第一个服务进程（模拟进程崩溃）...", flush=True)
        kill_server(proc1, log1)

        port2 = free_port()
        base2 = f"http://127.0.0.1:{port2}"
        print(f"[demo] 用同一状态目录重启服务: {base2}")
        proc2, log2 = start_server(data_dir, port2, "server-2.log")
        try:
            state2 = get_state(base2)
            report.check("重启后 boot_count 递增（同一状态文件被重新加载）",
                         state2["meta"]["boot_count"] == 2,
                         f"boot_count={state2['meta']['boot_count']}")
            report.check("等待回应状态保留：op-restart-s3 仍为 pending",
                         state2["operations"].get(OP_RESTART_S3, {}).get("status") == "pending",
                         json.dumps(state2["operations"].get(OP_RESTART_S3), ensure_ascii=False))
            report.check("已回应状态保留：历史成功操作与 S1 上次确认时间仍在",
                         state2["operations"][OP_B1_S1]["status"] == "succeeded"
                         and state2["screens"]["S1"]["last_confirmed_at"] == s1_lc)
            report.check("重启后 S3 实际版本仍是 v3（补回执前不跳变）",
                         state2["screens"]["S3"]["actual_version"] == "v3")

            st, applied = post_sample_now(base2, "post_restart_s3_v1.json")
            op_r = wait_op_terminal(base2, OP_RESTART_S3, timeout=6)
            state2 = get_state(base2)
            events_after_first = len(state2["events"])
            report.check("重启后补回应被配对应用 (applied)",
                         st == 200 and applied.get("applied") is True
                         and op_r.get("status") == "succeeded", f"HTTP {st} {applied} op={op_r.get('status')}")
            report.check("S3 实际版本变为 v1 并刷新上次确认时间",
                         state2["screens"]["S3"]["actual_version"] == "v1"
                         and bool(state2["screens"]["S3"]["last_confirmed_at"]))

            st, dup2 = post_sample_now(base2, "post_restart_s3_v1.json")
            state2 = get_state(base2)
            report.check("重启后重复补回应同样幂等 (duplicate=true，不增事件/回执)",
                         st == 200 and dup2.get("duplicate") is True
                         and len(state2["events"]) == events_after_first
                         and len(state2["operations"][OP_RESTART_S3]["receipts"]) == 1,
                         f"HTTP {st} {dup2} events={len(state2['events'])}")

            # ------------------------------------------------ 5. 最终核对
            report.section("最终核对｜三台虚拟屏幕实际版本")
            final = get_state(base2)
            print_screen_table(final, "最终实际版本（以控制服务中经配对校验的回执为准）：")
            print("\n  期望矩阵：")
            all_ok = True
            for sid in ("S1", "S2", "S3"):
                actual = final["screens"][sid]["actual_version"]
                expected = EXPECTED_FINAL[sid]
                ok = actual == expected
                all_ok &= ok
                print(f"    {sid} {final['screens'][sid]['name']:<8} 实际={actual} "
                      f"({VERSION_NAMES.get(actual, '?')})  期望={expected} "
                      f"-> {'一致 ✅' if ok else '不一致 ❌'}")
            report.check("三台屏幕实际版本与剧本期望完全一致", all_ok,
                         json.dumps({k: v["actual_version"] for k, v in final["screens"].items()},
                                    ensure_ascii=False))

            print("\n  回执处理审计（被拒/过期，均未改动屏幕版本）：")
            for entry in final["receipt_audit"]:
                print(f"    - {entry['at']} {entry.get('verdict'):<16} "
                      f"receipt={entry.get('receipt_id')} screen={entry.get('screen_id')} "
                      f"op={entry.get('op_id')}")
            print(f"\n  事件流水共 {len(final['events'])} 条；"
                  f"去重回执 id {len(final['seen_receipts'])} 个；"
                  f"审计记录 {len(final['receipt_audit'])} 条。")

            (data_dir / "verification.json").write_text(
                json.dumps({
                    "expected": EXPECTED_FINAL,
                    "actual": {sid: final["screens"][sid]["actual_version"]
                               for sid in sorted(final["screens"])},
                    "checks": report.checks,
                    "failures": report.failures,
                }, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
            print(f"\n[demo] 核对报告已写入: {data_dir / 'verification.json'}")
            print(f"[demo] 两个服务日志: {data_dir / 'server-1.log'} / server-2.log")
        finally:
            kill_server(proc2, log2)
    finally:
        # 若场景 4 之前异常退出，确保第一个进程也被回收。
        if proc1.poll() is None:
            kill_server(proc1, log1)

    # ------------------------------------------------ 总结
    report.section("结论")
    print(f"  断言 {len(report.checks)} 项，失败 {report.failures} 项。")
    if report.failures == 0:
        print("  ✅ 全部通过：确认闸门、回执配对/防过期、同屏锁与异屏并行、")
        print("     失败单独重试、重启状态恢复与回执幂等均符合要求。")
        return 0
    print("  ❌ 存在失败项，请查看上方明细与服务日志。")
    return 1


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="展厅指示牌切换：可控回执端到端演示")
    parser.add_argument("--data", default=str(DEFAULT_DATA_DIR),
                        help="状态与日志目录（默认 ./.demo-data，每次运行清空重建）")
    args = parser.parse_args(argv)
    return run(Path(args.data))


if __name__ == "__main__":
    raise SystemExit(main())
