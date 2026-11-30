#!/usr/bin/env python3
"""本地一键演示：起服务 -> 跑全部关键场景 -> 审计 -> 关服务。

用法：
    python demo/run_demo.py
    python demo/run_demo.py --event-log data/demo-log.jsonl

脚本只依赖标准库，会自己拉起并关闭服务子进程，不影响手动启动的服务。
"""

from __future__ import annotations

import argparse
import http.client
import json
import os
import socket
import subprocess
import sys
import threading
import time
import uuid

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def rid() -> str:
    return "req-" + uuid.uuid4().hex[:12]


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def call(port: int, method: str, path: str, body: dict | None = None):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    payload = None
    headers = {}
    if body is not None:
        payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    conn.request(method, path, body=payload, headers=headers)
    resp = conn.getresponse()
    data = json.loads(resp.read().decode("utf-8"))
    conn.close()
    return resp.status, data


def show(title: str, status: int, data):
    print(f"\n--- {title} -> HTTP {status}")
    print(json.dumps(data, ensure_ascii=False, indent=2))


def wait_ready(port: int, proc: subprocess.Popen, deadline_s: float = 10):
    deadline = time.time() + deadline_s
    while time.time() < deadline:
        if proc.poll() is not None:
            raise RuntimeError("服务进程提前退出")
        try:
            status, _ = call(port, "GET", "/counters")
            if status == 200:
                return
        except OSError:
            pass
        time.sleep(0.05)
    raise RuntimeError("等服务就绪超时")


def start_server(port: int, log_path: str) -> subprocess.Popen:
    proc = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "app",
            "--port",
            str(port),
            "--event-log",
            log_path,
        ],
        cwd=REPO_ROOT,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    wait_ready(port, proc)
    return proc


def main() -> int:
    parser = argparse.ArgumentParser(description="凭条交接本地演示")
    parser.add_argument("--event-log", default="data/demo-log.jsonl")
    args = parser.parse_args()

    log_path = os.path.join(REPO_ROOT, args.event_log)
    os.makedirs(os.path.dirname(log_path), exist_ok=True)
    if os.path.exists(log_path):
        os.remove(log_path)  # 演示每次从初始样例开始

    port = free_port()
    print(f"启动服务（端口 {port}，日志 {log_path}）...")
    proc = start_server(port, log_path)

    try:
        print("=" * 70)
        print("场景 1：查看初始样例——三处柜台、5 张凭条、各自持有者")
        print("=" * 70)
        show("GET /counters", *call(port, "GET", "/counters"))
        show("GET /vouchers", *call(port, "GET", "/vouchers"))

        print("\n" + "=" * 70)
        print("场景 2：counter-a 把 V-1001 发往 counter-b，确认前持有者不变")
        print("=" * 70)
        send_body = {
            "voucher_id": "V-1001",
            "from_counter": "counter-a",
            "to_counter": "counter-b",
            "request_id": rid(),
        }
        status, sent = call(port, "POST", "/handoffs/send", send_body)
        show("发起交接", status, sent)
        show("再查凭条（持有者仍是 counter-a，状态 pending）", *call(port, "GET", "/vouchers/V-1001"))
        show("GET /pending（在途交接与方向）", *call(port, "GET", "/pending"))

        print("\n" + "=" * 70)
        print("场景 3：误点重复——同一个请求再发两次，结果完全一致")
        print("=" * 70)
        s1, r1 = call(port, "POST", "/handoffs/send", send_body)
        s2, r2 = call(port, "POST", "/handoffs/send", send_body)
        print(f"两次重复请求 HTTP 状态: {s1}, {s2}；handoff_id 一致: {r1['handoff_id'] == r2['handoff_id'] == sent['handoff_id']}")

        print("\n-- 同一凭条不能同时发起第二次交接（新 request_id 也被拒）")
        show(
            "重复发起被拒",
            *call(
                port,
                "POST",
                "/handoffs/send",
                {
                    "voucher_id": "V-1001",
                    "from_counter": "counter-a",
                    "to_counter": "counter-c",
                    "request_id": rid(),
                },
            ),
        )

        print("\n-- 只有指定接收方 counter-b 能确认")
        show(
            "counter-c 尝试确认被拒",
            *call(
                port,
                "POST",
                "/handoffs/confirm",
                {"handoff_id": sent["handoff_id"], "counter": "counter-c", "request_id": rid()},
            ),
        )

        print("\n" + "=" * 70)
        print("场景 4：confirm 与 withdraw 同时到达，只有一个能改持有者")
        print("=" * 70)
        # 先把场景 2 的交接确认掉，腾出 V-1001 再制造一轮竞争
        confirm_body = {
            "handoff_id": sent["handoff_id"],
            "counter": "counter-b",
            "request_id": rid(),
        }
        show("接收方确认 V-1001", *call(port, "POST", "/handoffs/confirm", confirm_body))
        # 重复确认返回一致结果
        show("同一确认请求重复到达", *call(port, "POST", "/handoffs/confirm", confirm_body))

        _, race_sent = call(
            port,
            "POST",
            "/handoffs/send",
            {
                "voucher_id": "V-1001",
                "from_counter": "counter-b",
                "to_counter": "counter-c",
                "request_id": rid(),
            },
        )
        hid = race_sent["handoff_id"]
        barrier = threading.Barrier(2)
        race_results = []

        def race_confirm():
            barrier.wait()
            race_results.append(
                call(
                    port,
                    "POST",
                    "/handoffs/confirm",
                    {"handoff_id": hid, "counter": "counter-c", "request_id": rid()},
                )
            )

        def race_withdraw():
            barrier.wait()
            race_results.append(
                call(
                    port,
                    "POST",
                    "/handoffs/withdraw",
                    {"handoff_id": hid, "counter": "counter-b", "request_id": rid()},
                )
            )

        t1 = threading.Thread(target=race_confirm)
        t2 = threading.Thread(target=race_withdraw)
        t1.start()
        t2.start()
        t1.join()
        t2.join()
        for code, body in race_results:
            print(f"  竞争请求结果 HTTP {code}: state={body.get('state') or body['error']['message']}")
        winner = next(b for c, b in race_results if c == 200)["state"]
        show("竞争后凭条状态", *call(port, "GET", "/vouchers/V-1001"))
        print(f"==> 获胜动作: {winner}；另一个动作再试仍被 409 拒绝，终态不可翻转")

        print("\n" + "=" * 70)
        print("场景 5：未完成交接时重启服务，重启后接着撤回")
        print("=" * 70)
        _, pending_sent = call(
            port,
            "POST",
            "/handoffs/send",
            {
                "voucher_id": "V-1002",
                "from_counter": "counter-a",
                "to_counter": "counter-c",
                "request_id": rid(),
            },
        )
        print(f"发起交接 {pending_sent['handoff_id']} 后立即重启进程...")
        proc.terminate()
        proc.wait(timeout=5)
        proc = start_server(port, log_path)
        show("重启后的在途列表", *call(port, "GET", "/pending"))
        show(
            "重启后撤回",
            *call(
                port,
                "POST",
                "/handoffs/withdraw",
                {
                    "handoff_id": pending_sent["handoff_id"],
                    "counter": "counter-a",
                    "request_id": rid(),
                },
            ),
        )

        print("\n" + "=" * 70)
        print("场景 6：交接历史与事件日志（每次成功交接含前后持有者）")
        print("=" * 70)
        show("GET /handoffs", *call(port, "GET", "/handoffs"))
        status, events = call(port, "GET", "/events")
        print(f"事件日志共 {len(events['events'])} 条，类型分布:")
        counts = {}
        for e in events["events"]:
            counts[e["type"]] = counts.get(e["type"], 0) + 1
        for k, v in counts.items():
            print(f"  {k}: {v}")

        print("\n" + "=" * 70)
        print("场景 7：审计核对——凭条没丢、终态唯一、重放与实时状态一致")
        print("=" * 70)
        show("GET /audit", *call(port, "GET", "/audit"))
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()

    # 离线审计：服务已关闭，只拿日志文件重放
    print("\n" + "=" * 70)
    print("离线审计（服务已停，python -m app.audit_cli 直接读日志）")
    print("=" * 70)
    result = subprocess.run(
        [sys.executable, "-m", "app.audit_cli", "--event-log", log_path],
        cwd=REPO_ROOT,
    )
    print(f"\n日志文件可直接打开核对: {log_path}")
    return result.returncode


if __name__ == "__main__":
    sys.exit(main())
