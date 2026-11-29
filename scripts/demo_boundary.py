#!/usr/bin/env python3
"""换班边界固定请求演示:窗口前 / 窗口后 / 重启再查询。

场景(全部用演示时钟,可反复复跑,结果一致):
  班次 A 08:00-16:00,班次 B 16:00-24:00,确认窗口 = 结束前 30 分钟 ~ 结束后 30 分钟
  1) 15:00 窗口前:查窗口状态,补记应被拒绝
  2) 15:45 窗口内:补记写入当班 -> 确认固定 -> 重复补记/确认结果一致 -> 发起更正链
  3) 16:40 窗口后(已跨到 B 班):迟到补记保留来源、进入待确认,不混入 A 班有效记录
  4) 重启服务后再查询:窗口状态、记录分布、幂等重放结果与重启前一致

用法:  python3 scripts/demo_boundary.py
"""
from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
PORT = 8471
BASE = f"http://127.0.0.1:{PORT}"

CHECKS: list[tuple[str, bool, str]] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    CHECKS.append((name, ok, detail))
    print(f"  [{'PASS' if ok else 'FAIL'}] {name}" + (f"  -- {detail}" if detail else ""))


def req(method: str, path: str, body: dict | None = None) -> tuple[int, dict]:
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(
        BASE + path, data=data, method=method,
        headers={"Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(r) as resp:
            return resp.status, json.loads(resp.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())


def start_server(store_path: str) -> subprocess.Popen:
    env = {**os.environ, "HANDOVER_STORE": store_path}
    proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "server.api:app",
         "--host", "127.0.0.1", "--port", str(PORT), "--log-level", "warning"],
        cwd=REPO, env=env,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    for _ in range(100):
        try:
            code, _ = req("GET", "/health")
            if code == 200:
                return proc
        except urllib.error.URLError:
            time.sleep(0.1)
    proc.kill()
    raise RuntimeError("服务启动超时")


def stop_server(proc: subprocess.Popen) -> None:
    proc.send_signal(signal.SIGTERM)
    proc.wait(timeout=10)


def main() -> int:
    store_path = os.path.join(tempfile.gettempdir(), "handover-demo-store.json")
    if os.path.exists(store_path):
        os.remove(store_path)

    proc = start_server(store_path)
    try:
        print("== 准备:班次 A 08:00-16:00 / 班次 B 16:00-24:00,窗口 ±30 分钟 ==")
        req("POST", "/shifts", {"shifts": [
            {"id": "A", "name": "维修一班", "start_at": "2026-11-30T08:00:00+00:00",
             "end_at": "2026-11-30T16:00:00+00:00"},
            {"id": "B", "name": "维修二班", "start_at": "2026-11-30T16:00:00+00:00",
             "end_at": "2026-12-01T00:00:00+00:00"},
        ]})
        code, _ = req("POST", "/shifts/A/records",
                      {"records": [{"id": "R1", "content": "3 号泵巡检正常,交接给下一班"}]})
        check("录入待交接记录 R1", code == 201)

        print("\n== 1) 15:00 窗口前 ==")
        req("POST", "/clock", {"set": "2026-11-30T15:00:00+00:00"})
        _, shift_a = req("GET", "/shifts/A")
        check("窗口状态 before_window", shift_a["operable"]["window_state"] == "before_window")
        check("不可补记/不可确认",
              not shift_a["operable"]["can_supplement"] and not shift_a["operable"]["can_confirm"])
        code, body = req("POST", "/shifts/A/supplements", {"key": "s0", "content": "窗口前的补记"})
        check("窗口前补记被拒绝(409)", code == 409 and body["error"] == "window_not_open")

        print("\n== 2) 15:45 窗口内 ==")
        req("POST", "/clock", {"set": "2026-11-30T15:45:00+00:00"})
        code, s1 = req("POST", "/shifts/A/supplements", {"key": "s1", "content": "补充:3 号泵油温偏高,已观察"})
        check("窗口内补记写入当班(effective)", code == 201 and s1["status"] == "effective")
        code, c1 = req("POST", "/shifts/A/confirm")
        check("窗口内确认成功", code == 200 and c1["status"] == "confirmed")
        check("确认固定了 R1 与 s1",
              c1["fixed_records"] == ["R1"] and c1["fixed_supplements"] == [s1["id"]])
        code, c1b = req("POST", "/shifts/A/confirm")
        check("重复确认幂等", code == 200 and c1b["idempotent_replay"]
              and c1b["confirmed_at"] == c1["confirmed_at"])
        code, s1b = req("POST", "/shifts/A/supplements", {"key": "s1", "content": "重复提交"})
        check("重复补记幂等(同 key 返回首次结果)",
              code == 201 and s1b["idempotent_replay"] and s1b["id"] == s1["id"])

        code, cor1 = req("POST", "/records/R1/corrections",
                         {"key": "c1", "content": "更正:3 号泵为 2 号泵,口误"})
        check("确认后可发起更正", code == 201)
        code, cor2 = req("POST", f"/corrections/{cor1['id']}/corrections",
                         {"key": "c2", "content": "再更正:是 3 号泵无误,油温已复查正常"})
        check("可对更正再更正(链式)", code == 201)
        _, rec = req("GET", "/records/R1")
        chain = rec["correction_chain"]["chain"]
        check("更正链完整(原记录 + 2 条更正)", len(chain) == 3)
        check("链尾为当前有效版本",
              chain[-1]["is_current_effective"] and chain[-1]["id"] == cor2["id"]
              and not chain[0]["is_current_effective"])

        print("\n== 3) 16:40 窗口后(已跨到 B 班)==")
        req("POST", "/clock", {"set": "2026-11-30T16:40:00+00:00"})
        _, shift_a = req("GET", "/shifts/A")
        check("A 班窗口状态 after_window", shift_a["operable"]["window_state"] == "after_window")
        code, s2 = req("POST", "/shifts/A/supplements", {"key": "s2", "content": "迟到补记:忘记录入 1 号阀门状态"})
        check("迟到补记进入待确认", code == 201 and s2["status"] == "pending_confirmation")
        check("迟到补记保留来源班次", s2["shift_id"] == "A")
        _, view = req("GET", "/shifts/A/records")
        eff_ids = [s["id"] for s in view["supplements"]["effective"]]
        pen_ids = [s["id"] for s in view["supplements"]["pending_confirmation"]]
        check("迟到补记未混入当班有效记录", s2["id"] not in eff_ids and s2["id"] in pen_ids)
        check("窗口内补记仍在当班有效记录", s1["id"] in eff_ids)

        print("\n== 4) 重启服务,再查询 ==")
        snapshot = view
        stop_server(proc)
        proc = start_server(store_path)
        _, shift_a2 = req("GET", "/shifts/A")
        check("重启后窗口状态一致(after_window)",
              shift_a2["operable"]["window_state"] == "after_window")
        _, view2 = req("GET", "/shifts/A/records")
        check("重启后记录分布一致", view2["supplements"] == snapshot["supplements"]
              and [r["id"] for r in view2["records"]] == [r["id"] for r in snapshot["records"]])
        code, s2b = req("POST", "/shifts/A/supplements", {"key": "s2", "content": "重启后重复提交"})
        check("重启后重复补记仍幂等(待确认不重复)",
              code == 201 and s2b["idempotent_replay"] and s2b["status"] == "pending_confirmation")
        code, c1c = req("POST", "/shifts/A/confirm")
        check("重启后重复确认仍幂等", code == 200 and c1c["idempotent_replay"]
              and c1c["confirmed_at"] == c1["confirmed_at"])
        _, rec2 = req("GET", "/records/R1")
        check("重启后更正链一致", rec2["correction_chain"] == rec["correction_chain"])

        code, s2c = req("POST", f"/supplements/{s2['id']}/accept")
        check("待确认补记可被接受生效(来源班次不变)",
              code == 200 and s2c["status"] == "effective" and s2c["shift_id"] == "A")
    finally:
        stop_server(proc)

    failed = [c for c in CHECKS if not c[1]]
    print(f"\n结果: {len(CHECKS) - len(failed)}/{len(CHECKS)} 通过")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
