"""端到端测试：真实启动 HTTP 服务子进程，覆盖

- 初始样例与状态查询
- 正常交接全流程、非持有者/非接收方被拒
- 误点重复（send / confirm 幂等，返回一致结果）
- confirm 与 withdraw 两请求竞争，只有一个改变持有者
- 未完成交接时重启，重启后接着确认或撤回
- 审计核对凭条没有丢失
"""

from __future__ import annotations

import http.client
import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import uuid

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def request(method: str, path: str, body: dict | None = None, port: int = 0):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    headers = {}
    payload = None
    if body is not None:
        payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    conn.request(method, path, body=payload, headers=headers)
    resp = conn.getresponse()
    data = json.loads(resp.read().decode("utf-8"))
    conn.close()
    return resp.status, data


def rid() -> str:
    return "req-" + uuid.uuid4().hex[:12]


class ServerProc:
    def __init__(self, log_path: str, port: int):
        self.log_path = log_path
        self.port = port
        self.proc: subprocess.Popen | None = None

    def start(self):
        self.proc = subprocess.Popen(
            [
                sys.executable,
                "-m",
                "app",
                "--port",
                str(self.port),
                "--event-log",
                self.log_path,
            ],
            cwd=REPO_ROOT,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
        )
        deadline = time.time() + 10
        while time.time() < deadline:
            if self.proc.poll() is not None:
                output = self.proc.stdout.read()
                self.proc.stdout.close()
                raise RuntimeError("服务启动失败:\n" + output)
            try:
                status, _ = request("GET", "/counters", port=self.port)
                if status == 200:
                    return
            except OSError:
                pass
            time.sleep(0.05)
        self.proc.kill()
        self.proc.wait()
        self.proc.stdout.close()
        raise RuntimeError("服务启动超时")

    def stop(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait()
        if self.proc and self.proc.stdout:
            self.proc.stdout.close()


class HandoffTestCase(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.mkdtemp(prefix="handoff-test-")
        self.log_path = os.path.join(self.tmpdir, "eventlog.jsonl")
        self.port = free_port()
        self.server = ServerProc(self.log_path, self.port)
        self.server.start()

    def tearDown(self):
        self.server.stop()

    def call(self, method, path, body=None):
        return request(method, path, body, port=self.port)

    def send(self, voucher, sender, receiver, request_id=None):
        return self.call(
            "POST",
            "/handoffs/send",
            {
                "voucher_id": voucher,
                "from_counter": sender,
                "to_counter": receiver,
                "request_id": request_id or rid(),
            },
        )

    def test_01_initial_sample_and_state(self):
        status, data = self.call("GET", "/vouchers")
        self.assertEqual(status, 200)
        vouchers = {v["voucher_id"]: v for v in data["vouchers"]}
        self.assertEqual(len(vouchers), 5)
        self.assertEqual(vouchers["V-1001"]["holder"], "counter-a")
        self.assertEqual(vouchers["V-1003"]["holder"], "counter-b")
        self.assertEqual(vouchers["V-1004"]["holder"], "counter-c")
        for v in vouchers.values():
            self.assertEqual(v["status"], "held")
            self.assertIsNone(v["pending_handoff"])

        status, data = self.call("GET", "/counters")
        self.assertEqual(data["counters"], ["counter-a", "counter-b", "counter-c"])
        status, data = self.call("GET", "/pending")
        self.assertEqual(data["pending"], [])

    def test_02_full_handoff_only_named_receiver_confirms(self):
        status, sent = self.send("V-1003", "counter-b", "counter-c")
        self.assertEqual(status, 201)
        hid = sent["handoff_id"]

        # 确认前实际持有者仍是交出方
        status, v = self.call("GET", "/vouchers/V-1003")
        self.assertEqual(v["holder"], "counter-b")
        self.assertEqual(v["status"], "pending")
        self.assertEqual(v["pending_handoff"]["to_counter"], "counter-c")

        # 第三方柜台不能确认
        status, err = self.call(
            "POST",
            "/handoffs/confirm",
            {"handoff_id": hid, "counter": "counter-a", "request_id": rid()},
        )
        self.assertEqual(status, 403)

        # 交出方自己也不能确认（它不是接收方）
        status, err = self.call(
            "POST",
            "/handoffs/confirm",
            {"handoff_id": hid, "counter": "counter-b", "request_id": rid()},
        )
        self.assertEqual(status, 403)

        # 指定接收方确认
        status, done = self.call(
            "POST",
            "/handoffs/confirm",
            {"handoff_id": hid, "counter": "counter-c", "request_id": rid()},
        )
        self.assertEqual(status, 200)
        self.assertEqual(done["state"], "confirmed")
        self.assertEqual(done["old_holder"], "counter-b")
        self.assertEqual(done["new_holder"], "counter-c")

        status, v = self.call("GET", "/vouchers/V-1003")
        self.assertEqual(v["holder"], "counter-c")
        self.assertEqual(v["status"], "held")
        self.assertIsNone(v["pending_handoff"])

        # 交接历史可查前后状态
        status, h = self.call("GET", f"/handoffs/{hid}")
        self.assertEqual(h["state"], "confirmed")
        self.assertEqual(h["old_holder"], "counter-b")
        self.assertEqual(h["new_holder"], "counter-c")

    def test_03_duplicate_send_returns_same_result(self):
        request_id = rid()
        s1, first = self.send("V-1001", "counter-a", "counter-b", request_id)
        s2, second = self.send("V-1001", "counter-a", "counter-b", request_id)
        self.assertEqual((s1, s2), (201, 201))
        self.assertEqual(first["handoff_id"], second["handoff_id"])

        # 只发起了一次交接
        status, data = self.call("GET", "/handoffs")
        self.assertEqual(len(data["handoffs"]), 1)
        status, data = self.call("GET", "/events")
        sent_events = [e for e in data["events"] if e["type"] == "handoff-sent"]
        self.assertEqual(len(sent_events), 1)
        replay_events = [e for e in data["events"] if e["type"] == "idempotent-replay"]
        self.assertEqual(len(replay_events), 1)

    def test_04_duplicate_confirm_returns_same_result(self):
        _, sent = self.send("V-1002", "counter-a", "counter-c")
        confirm_body = {
            "handoff_id": sent["handoff_id"],
            "counter": "counter-c",
            "request_id": rid(),
        }
        s1, c1 = self.call("POST", "/handoffs/confirm", confirm_body)
        s2, c2 = self.call("POST", "/handoffs/confirm", confirm_body)
        self.assertEqual((s1, s2), (200, 200))
        self.assertEqual(c1, c2)

        status, data = self.call("GET", "/events")
        confirmed = [e for e in data["events"] if e["type"] == "handoff-confirmed"]
        self.assertEqual(len(confirmed), 1)

    def test_05_second_handoff_blocked_while_pending(self):
        s1, _ = self.send("V-1001", "counter-a", "counter-b")
        self.assertEqual(s1, 201)
        s2, err = self.send("V-1001", "counter-a", "counter-c")
        self.assertEqual(s2, 409)
        self.assertIn("进行中的交接", err["error"]["message"])

        status, pending = self.call("GET", "/pending")
        self.assertEqual(len(pending["pending"]), 1)
        self.assertEqual(pending["pending"][0]["to_counter"], "counter-b")

    def test_06_withdraw_before_accept_then_resend(self):
        _, sent = self.send("V-1004", "counter-c", "counter-a")
        hid = sent["handoff_id"]

        status, w = self.call(
            "POST",
            "/handoffs/withdraw",
            {"handoff_id": hid, "counter": "counter-c", "request_id": rid()},
        )
        self.assertEqual(status, 200)
        self.assertEqual(w["state"], "withdrawn")
        self.assertEqual(w["holder_unchanged"], "counter-c")

        # 撤回后确认必须失败
        status, err = self.call(
            "POST",
            "/handoffs/confirm",
            {"handoff_id": hid, "counter": "counter-a", "request_id": rid()},
        )
        self.assertEqual(status, 409)

        # 凭条回到可交接状态，持有者没变
        status, v = self.call("GET", "/vouchers/V-1004")
        self.assertEqual(v["status"], "held")
        self.assertEqual(v["holder"], "counter-c")

        # 可以重新发起
        status, again = self.send("V-1004", "counter-c", "counter-b")
        self.assertEqual(status, 201)
        self.assertNotEqual(again["handoff_id"], hid)

    def test_07_race_confirm_vs_withdraw_only_one_wins(self):
        # 多轮竞争：每轮 confirm 和 withdraw 同时打到服务上。
        # 凭条会在两个柜台间来回，所以交出方按当前持有者动态决定。
        rounds = 12
        other = {"counter-a": "counter-c", "counter-c": "counter-a"}
        for i in range(rounds):
            _, before = self.call("GET", "/vouchers/V-1005")
            sender = before["holder"]
            receiver = other[sender]
            status, sent = self.send("V-1005", sender, receiver)
            self.assertEqual(status, 201, sent)
            hid = sent["handoff_id"]
            barrier = threading.Barrier(2)
            results: list[tuple] = []

            def do_confirm():
                barrier.wait()
                results.append(
                    self.call(
                        "POST",
                        "/handoffs/confirm",
                        {
                            "handoff_id": hid,
                            "counter": receiver,
                            "request_id": rid(),
                        },
                    )
                )

            def do_withdraw():
                barrier.wait()
                results.append(
                    self.call(
                        "POST",
                        "/handoffs/withdraw",
                        {
                            "handoff_id": hid,
                            "counter": sender,
                            "request_id": rid(),
                        },
                    )
                )

            t1 = threading.Thread(target=do_confirm)
            t2 = threading.Thread(target=do_withdraw)
            t1.start()
            t2.start()
            t1.join()
            t2.join()

            statuses = sorted(code for code, _ in results)
            self.assertEqual(
                statuses,
                [200, 409],
                f"第 {i + 1} 轮：必须恰好一个成功一个失败，实际 {statuses}",
            )
            winner = next(body for code, body in results if code == 200)["state"]

            status, v = self.call("GET", "/vouchers/V-1005")
            if winner == "confirmed":
                self.assertEqual(v["holder"], receiver)
            else:
                self.assertEqual(v["holder"], sender)
            self.assertEqual(v["status"], "held")

            # 失败方再试一次仍然失败，终态不能翻转
            if winner == "confirmed":
                code, _ = self.call(
                    "POST",
                    "/handoffs/withdraw",
                    {"handoff_id": hid, "counter": sender, "request_id": rid()},
                )
            else:
                code, _ = self.call(
                    "POST",
                    "/handoffs/confirm",
                    {"handoff_id": hid, "counter": receiver, "request_id": rid()},
                )
            self.assertEqual(code, 409)

        # 12 轮竞争后审计依然通过
        status, report = self.call("GET", "/audit")
        self.assertEqual(status, 200)
        self.assertTrue(report["ok"], report["problems"])
        self.assertEqual(report["voucher_total"], 5)

    def test_08_race_duplicate_confirms_both_same(self):
        _, sent = self.send("V-1001", "counter-a", "counter-b")
        body = {
            "handoff_id": sent["handoff_id"],
            "counter": "counter-b",
            "request_id": rid(),
        }
        barrier = threading.Barrier(2)
        results = []

        def hit():
            barrier.wait()
            results.append(self.call("POST", "/handoffs/confirm", body))

        t1 = threading.Thread(target=hit)
        t2 = threading.Thread(target=hit)
        t1.start()
        t2.start()
        t1.join()
        t2.join()

        self.assertEqual([code for code, _ in results], [200, 200])
        self.assertEqual(results[0][1], results[1][1])
        status, data = self.call("GET", "/events")
        self.assertEqual(
            len([e for e in data["events"] if e["type"] == "handoff-confirmed"]), 1
        )

    def test_09_restart_with_pending_handoff_then_confirm(self):
        _, sent = self.send("V-1002", "counter-a", "counter-b")
        hid = sent["handoff_id"]

        # 未完成交接时重启进程
        self.server.stop()
        self.server.start()

        # 重启后在途交接还在，持有者仍是交出方
        status, v = self.call("GET", "/vouchers/V-1002")
        self.assertEqual(v["status"], "pending")
        self.assertEqual(v["holder"], "counter-a")
        self.assertEqual(v["pending_handoff"]["handoff_id"], hid)

        status, pending = self.call("GET", "/pending")
        self.assertEqual(len(pending["pending"]), 1)

        # 重启前的幂等响应同样能重放：重复 send 原样返回
        status, again = self.send(
            "V-1002", "counter-a", "counter-b", sent["request_id"]
        )
        self.assertEqual(status, 201)
        self.assertEqual(again["handoff_id"], hid)

        # 接着确认成功
        status, done = self.call(
            "POST",
            "/handoffs/confirm",
            {"handoff_id": hid, "counter": "counter-b", "request_id": rid()},
        )
        self.assertEqual(status, 200)
        self.assertEqual(done["new_holder"], "counter-b")

        status, report = self.call("GET", "/audit")
        self.assertTrue(report["ok"], report["problems"])

    def test_10_restart_then_withdraw(self):
        _, sent = self.send("V-1001", "counter-a", "counter-c")
        hid = sent["handoff_id"]
        self.server.stop()
        self.server.start()

        status, w = self.call(
            "POST",
            "/handoffs/withdraw",
            {"handoff_id": hid, "counter": "counter-a", "request_id": rid()},
        )
        self.assertEqual(status, 200)
        self.assertEqual(w["state"], "withdrawn")
        status, v = self.call("GET", "/vouchers/V-1001")
        self.assertEqual(v["holder"], "counter-a")
        self.assertEqual(v["status"], "held")

    def test_11_audit_reports_no_lost_voucher(self):
        self.send("V-1001", "counter-a", "counter-b")  # 留一个在途
        _, sent = self.send("V-1003", "counter-b", "counter-a")
        self.call(
            "POST",
            "/handoffs/confirm",
            {
                "handoff_id": sent["handoff_id"],
                "counter": "counter-a",
                "request_id": rid(),
            },
        )
        status, report = self.call("GET", "/audit")
        self.assertEqual(status, 200)
        self.assertTrue(report["ok"], report["problems"])
        self.assertEqual(report["voucher_total"], report["expected_total"])
        self.assertEqual(report["in_flight"], 1)
        self.assertEqual(report["handoffs"]["confirmed"], 1)
        # 持有者分布加总仍是 5 张
        self.assertEqual(sum(report["holder_distribution"].values()), 5)

    def test_12_non_holder_and_unknown_rejected(self):
        # 非持有者发起交接
        status, err = self.send("V-1001", "counter-b", "counter-c")
        self.assertEqual(status, 403)

        # 不存在的凭条 / 交接
        status, err = self.send("V-9999", "counter-a", "counter-b")
        self.assertEqual(status, 404)
        status, err = self.call(
            "GET",
            "/handoffs/H-nope",
        )
        self.assertEqual(status, 404)

    def test_13_request_id_reuse_with_different_body_rejected(self):
        request_id = rid()
        self.send("V-1001", "counter-a", "counter-b", request_id)
        # 同一个 request_id 换了凭条/方向，必须报错而不是默默按新请求执行
        status, err = self.send("V-1002", "counter-a", "counter-c", request_id)
        self.assertEqual(status, 409)
        self.assertIn("request_id", err["error"]["message"])

    def test_14_offline_audit_cli_on_log_file(self):
        _, sent = self.send("V-1004", "counter-c", "counter-b")
        self.call(
            "POST",
            "/handoffs/confirm",
            {
                "handoff_id": sent["handoff_id"],
                "counter": "counter-b",
                "request_id": rid(),
            },
        )
        proc = subprocess.run(
            [
                sys.executable,
                "-m",
                "app.audit_cli",
                "--event-log",
                self.log_path,
            ],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
        )
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        report, _ = json.JSONDecoder().raw_decode(proc.stdout.lstrip())
        self.assertTrue(report["ok"])
        self.assertEqual(report["voucher_total"], 5)


if __name__ == "__main__":
    unittest.main(verbosity=2)
