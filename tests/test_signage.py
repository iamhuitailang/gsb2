"""核心规则与 HTTP 接口测试（纯标准库 unittest）。"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from signage.controller import ApiError, Controller
from signage.demo import http_request
from signage.server import create_server
from signage.simulator import VirtualDisplayFleet

REPO_ROOT = Path(__file__).resolve().parent.parent


def build_pair(base: Path):
    state_path = base / "state.json"
    controller = Controller(str(state_path))
    fleet = VirtualDisplayFleet(controller)
    controller.attach_fleet(fleet)
    return controller, fleet, state_path


def ack(rid: str, sid: str, oid: str, version: str, status: str = "ack") -> dict:
    return {
        "receipt_id": rid, "screen_id": sid, "op_id": oid,
        "version": version, "status": status,
        "reported_at": "2026-01-01T00:00:00+08:00",
    }


class ControllerRulesTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.base = Path(self.tmp.name)
        self.c, self.fleet, self.state_path = build_pair(self.base)

    def tearDown(self) -> None:
        self.c.stop_watchdog()
        self.tmp.cleanup()

    # ---- 要求 1：预置 + 确认闸门
    def test_seed_and_confirm_gate(self) -> None:
        self.assertEqual(set(self.c.state["screens"]), {"S1", "S2", "S3"})
        self.assertEqual(
            {v["id"] for v in self.c.state["versions"].values() if v["confirmed"]},
            {"v1", "v2"},
        )
        self.assertTrue(all(s["actual_version"] == "v1"
                            for s in self.c.state["screens"].values()))

        with self.assertRaises(ApiError) as cm:
            self.c.switch("S1", "v9")
        self.assertEqual(cm.exception.code, "VERSION_NOT_FOUND")

        self.c.register_version("v9-draft", name="草稿画面")
        with self.assertRaises(ApiError) as cm:
            self.c.switch("S1", "v9-draft", op_id="op-draft")
        self.assertEqual(cm.exception.code, "VERSION_NOT_CONFIRMED")
        self.assertNotIn("op-draft", self.c.state["operations"])

        self.c.confirm_version("v3", name="活动版")
        op = self.c.switch("S1", "v3", op_id="op-a")
        self.assertEqual(op["status"], "pending")

        # 同屏并行被拒
        with self.assertRaises(ApiError) as cm:
            self.c.switch("S1", "v2", op_id="op-busy")
        self.assertEqual(cm.exception.code, "SCREEN_BUSY")
        self.assertEqual(cm.exception.extra["active_op_id"], "op-a")

        # 不相交屏幕可以并行
        self.c.switch("S2", "v2", op_id="op-s2")
        self.c.switch("S3", "v2", op_id="op-s3")
        self.assertEqual(
            {o["status"] for o in self.c.state["operations"].values()}, {"pending"}
        )

        # S1 的 op-a 经回执成功后屏幕释放；此时复用已存在的 op_id 必须被拒
        self.c.apply_receipt(ack("r-a-ok", "S1", "op-a", "v3"))
        self.assertEqual(self.c.state["screens"]["S1"]["actual_version"], "v3")
        with self.assertRaises(ApiError) as cm:
            self.c.switch("S1", "v2", op_id="op-a")
        self.assertEqual(cm.exception.code, "OP_ID_EXISTS")

        # 而 S2 仍有 pending 操作时，同屏再次切换优先报 SCREEN_BUSY
        with self.assertRaises(ApiError) as cm:
            self.c.switch("S2", "v1", op_id="op-dup-on-busy")
        self.assertEqual(cm.exception.code, "SCREEN_BUSY")

    # ---- 要求 2：配对成功路径
    def test_receipt_completes_only_when_matched(self) -> None:
        self.c.switch("S1", "v2", op_id="op-ok")
        result = self.c.apply_receipt(ack("r-1", "S1", "op-ok", "v2"))
        self.assertTrue(result["applied"])
        self.assertEqual(result["verdict"], "applied")
        s1 = self.c.state["screens"]["S1"]
        self.assertEqual(s1["actual_version"], "v2")
        self.assertIsNotNone(s1["last_confirmed_at"])
        self.assertEqual(self.c.state["operations"]["op-ok"]["status"], "succeeded")
        self.assertEqual(
            self.c.state["operations"]["op-ok"]["receipts"][0]["receipt_id"], "r-1"
        )

    def test_screen_mismatch_rejected(self) -> None:
        self.c.switch("S1", "v2", op_id="op-a")
        self.c.switch("S2", "v2", op_id="op-b")
        result = self.c.apply_receipt(ack("r-mm", "S1", "op-b", "v2"))
        self.assertEqual(result["verdict"], "screen_mismatch")
        self.assertEqual(self.c.state["operations"]["op-b"]["status"], "pending")
        self.assertEqual(self.c.state["screens"]["S2"]["actual_version"], "v1")
        self.assertEqual(self.c.state["operations"]["op-a"]["status"], "pending")

    def test_version_mismatch_fails_without_rollback(self) -> None:
        self.c.switch("S1", "v2", op_id="op-vm")
        result = self.c.apply_receipt(ack("r-vm", "S1", "op-vm", "v1"))
        self.assertEqual(result["verdict"], "version_mismatch")
        self.assertEqual(self.c.state["operations"]["op-vm"]["status"], "failed")
        self.assertEqual(self.c.state["screens"]["S1"]["actual_version"], "v1")

    # ---- 要求 2/3：过期回应不能回滚；失败可单独重试
    def test_stale_receipt_after_retry_does_not_rollback(self) -> None:
        self.c.confirm_version("v3", name="活动版")
        self.c.switch("S1", "v2", op_id="op-old")
        self.c.mark_timeout("op-old")  # 模拟掉线看门狗
        self.assertEqual(self.c.state["screens"]["S1"]["active_op_id"], None)

        with self.assertRaises(ApiError) as cm:
            self.c.switch("S1", "v3", op_id="op-retry", retry_of="op-other")
        self.assertEqual(cm.exception.code, "RETRY_OP_NOT_FOUND")

        with self.assertRaises(ApiError) as cm:
            self.c.switch("S2", "v2", op_id="op-wrong-screen", retry_of="op-old")
        self.assertEqual(cm.exception.code, "RETRY_SCREEN_MISMATCH")

        op_new = self.c.switch("S1", "v3", op_id="op-new", retry_of="op-old")
        self.assertEqual(op_new["retry_of"], "op-old")
        self.assertEqual(self.c.state["operations"]["op-old"]["retried_by"], "op-new")

        self.c.apply_receipt(ack("r-new", "S1", "op-new", "v3"))
        self.assertEqual(self.c.state["screens"]["S1"]["actual_version"], "v3")

        # 旧操作的迟到 ACK（新 receipt_id，声称旧目标 v2）
        stale = self.c.apply_receipt(ack("r-stale", "S1", "op-old", "v2"))
        self.assertEqual(stale["verdict"], "stale_terminal")
        self.assertEqual(self.c.state["screens"]["S1"]["actual_version"], "v3")
        self.assertTrue(
            any(e["type"] == "stale_receipt_ignored" for e in self.c.state["events"])
        )
        self.assertTrue(
            any(a["verdict"] == "stale_terminal" for a in self.c.state["receipt_audit"])
        )

        # 对已成功操作再交一条“新”回执同样过期
        again = self.c.apply_receipt(ack("r-late-again", "S1", "op-new", "v2"))
        self.assertEqual(again["verdict"], "stale_terminal")
        self.assertEqual(self.c.state["screens"]["S1"]["actual_version"], "v3")

    def test_error_receipt_then_individual_retry(self) -> None:
        self.c.switch("S2", "v2", op_id="op-err")
        res = self.c.apply_receipt(ack("r-err", "S2", "op-err", "v2", status="error"))
        self.assertEqual(res["verdict"], "error")
        self.assertEqual(self.c.state["operations"]["op-err"]["status"], "failed")
        self.assertEqual(self.c.state["screens"]["S2"]["actual_version"], "v1")

        # S1 的成功切换不受 S2 失败影响，也不需要重试
        self.c.switch("S1", "v2", op_id="op-s1-ok")
        self.c.apply_receipt(ack("r-s1", "S1", "op-s1-ok", "v2"))
        self.assertEqual(self.c.state["screens"]["S1"]["actual_version"], "v2")

        self.c.switch("S2", "v2", op_id="op-s2-retry", retry_of="op-err")
        self.c.apply_receipt(ack("r-s2", "S2", "op-s2-retry", "v2"))
        self.assertEqual(self.c.state["screens"]["S2"]["actual_version"], "v2")
        # 成功的 S1 只有一条操作
        s1_ops = [o for o in self.c.state["operations"].values() if o["screen_id"] == "S1"]
        self.assertEqual(len(s1_ops), 1)

    # ---- 要求 4：幂等 + 重启持久化
    def test_duplicate_receipt_adds_no_records(self) -> None:
        self.c.switch("S1", "v2", op_id="op-dup")
        receipt = ack("r-dup", "S1", "op-dup", "v2")
        first = self.c.apply_receipt(receipt)
        self.assertTrue(first["applied"])
        events_n = len(self.c.state["events"])
        receipts_n = len(self.c.state["operations"]["op-dup"]["receipts"])
        lc = self.c.state["screens"]["S1"]["last_confirmed_at"]

        second = self.c.apply_receipt(dict(receipt))
        self.assertTrue(second["duplicate"])
        self.assertEqual(second["verdict"], "applied")  # 首次判定被记住
        self.assertEqual(len(self.c.state["events"]), events_n)
        self.assertEqual(len(self.c.state["operations"]["op-dup"]["receipts"]), receipts_n)
        self.assertEqual(self.c.state["screens"]["S1"]["last_confirmed_at"], lc)

    def test_restart_preserves_pending_and_responded(self) -> None:
        self.c.switch("S1", "v2", op_id="op-done")
        self.c.apply_receipt(ack("r-done", "S1", "op-done", "v2"))
        lc = self.c.state["screens"]["S1"]["last_confirmed_at"]
        self.c.switch("S2", "v2", op_id="op-wait")
        self.c.persist()

        # 模拟进程重启：用同一状态文件构造新控制器
        c2 = Controller(str(self.state_path))
        try:
            self.assertEqual(c2.state["meta"]["boot_count"], 2)
            self.assertEqual(c2.state["operations"]["op-done"]["status"], "succeeded")
            self.assertEqual(c2.state["operations"]["op-wait"]["status"], "pending")
            self.assertEqual(c2.state["screens"]["S1"]["actual_version"], "v2")
            self.assertEqual(c2.state["screens"]["S1"]["last_confirmed_at"], lc)
            self.assertEqual(c2.state["screens"]["S2"]["active_op_id"], "op-wait")

            # 重启后补回应
            res = c2.apply_receipt(ack("r-after-restart", "S2", "op-wait", "v2"))
            self.assertTrue(res["applied"])
            self.assertEqual(c2.state["screens"]["S2"]["actual_version"], "v2")

            # 重复补回应幂等
            dup = c2.apply_receipt(ack("r-after-restart", "S2", "op-wait", "v2"))
            self.assertTrue(dup["duplicate"])
        finally:
            c2.stop_watchdog()

    def test_watchdog_marks_stale_pending(self) -> None:
        c, _, _ = build_pair(self.base)
        try:
            c.start_watchdog(0.2, interval=0.05)
            c.switch("S1", "v2", op_id="op-watch")
            deadline = time.time() + 3
            while time.time() < deadline:
                if c.state["operations"]["op-watch"]["status"] == "failed":
                    break
                time.sleep(0.05)
            self.assertEqual(c.state["operations"]["op-watch"]["status"], "failed")
            self.assertIn("watchdog", c.state["operations"]["op-watch"]["error"])
            self.assertIsNone(c.state["screens"]["S1"]["active_op_id"])
        finally:
            c.stop_watchdog()

    # ---- 模拟器模式
    def test_fleet_modes(self) -> None:
        self.fleet.set_mode("S1", "delay", delay_ms=120)
        self.c.switch("S1", "v2", op_id="op-auto")
        deadline = time.time() + 3
        while time.time() < deadline:
            if self.c.state["operations"]["op-auto"]["status"] != "pending":
                break
            time.sleep(0.05)
        self.assertEqual(self.c.state["operations"]["op-auto"]["status"], "succeeded")
        self.assertEqual(len(self.fleet.screens["S1"]["commands"]), 1)

        self.fleet.set_mode("S2", "offline")
        self.c.switch("S2", "v2", op_id="op-off")
        time.sleep(0.25)
        self.assertEqual(self.c.state["operations"]["op-off"]["status"], "pending")
        # 通过模拟器控制口对当前 active 操作补回执
        out = self.fleet.send_receipt("S2")
        self.assertTrue(out["result"]["applied"])
        self.assertEqual(self.c.state["screens"]["S2"]["actual_version"], "v2")


class HttpApiTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.state_path = str(Path(self.tmp.name) / "state.json")
        self.httpd, self.controller, self.fleet = create_server(
            self.state_path, "127.0.0.1", 0
        )
        self.port = self.httpd.server_address[1]
        self.base = f"http://127.0.0.1:{self.port}"
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.controller.stop_watchdog()
        self.httpd.shutdown()
        self.httpd.server_close()
        self.tmp.cleanup()

    def test_full_http_flow_and_dashboard(self) -> None:
        status, health = http_request("GET", self.base + "/api/health")
        self.assertEqual(status, 200)
        self.assertTrue(health["ok"])

        status, _ = http_request("POST", self.base + "/api/versions/v3/confirm",
                                  {"name": "活动版"})
        self.assertEqual(status, 200)

        status, payload = http_request("POST", f"{self.base}/api/screens/S1/switch",
                                       {"target_version": "v3", "op_id": "http-op-1"})
        self.assertEqual(status, 202)
        self.assertEqual(payload["operation"]["status"], "pending")

        status, busy = http_request("POST", f"{self.base}/api/screens/S1/switch",
                                    {"target_version": "v2"})
        self.assertEqual(status, 409)
        self.assertEqual(busy["error"]["code"], "SCREEN_BUSY")

        status, receipt = http_request("POST", self.base + "/api/displays/receipts",
                                       ack("http-r-1", "S1", "http-op-1", "v3"))
        self.assertEqual(status, 200)
        self.assertTrue(receipt["applied"])

        status, screen = http_request("GET", f"{self.base}/api/screens/S1")
        self.assertEqual(status, 200)
        self.assertEqual(screen["actual_version"], "v3")
        self.assertEqual(len(screen["operations"]), 1)

        status, dup = http_request("POST", self.base + "/api/displays/receipts",
                                   ack("http-r-1", "S1", "http-op-1", "v3"))
        self.assertEqual(status, 200)
        self.assertTrue(dup["duplicate"])

        status, fleet = http_request("GET", self.base + "/api/sim/fleet")
        self.assertEqual(status, 200)
        self.assertEqual(len(fleet["screens"]), 3)

        with urllib.request.urlopen(self.base + "/", timeout=5) as resp:
            html = resp.read().decode("utf-8")
        self.assertIn("切换演示台", html)


class DemoEndToEndTest(unittest.TestCase):
    """真实跑一遍 signage.demo（含子进程重启），要求全部断言通过。"""

    def test_demo_script_passes(self) -> None:
        tmp = tempfile.mkdtemp(prefix="signage-demo-test-")
        try:
            proc = subprocess.run(
                [sys.executable, "-m", "signage.demo", "--data", tmp],
                cwd=str(REPO_ROOT), capture_output=True, text=True, timeout=90,
            )
            if proc.returncode != 0:
                self.fail(f"demo 退出码 {proc.returncode}\nSTDOUT:\n{proc.stdout}\n"
                          f"STDERR:\n{proc.stderr}")
            report = json.loads((Path(tmp) / "verification.json").read_text("utf-8"))
            self.assertEqual(report["failures"], 0,
                             json.dumps(report["checks"], ensure_ascii=False, indent=2))
            self.assertEqual(report["actual"], {"S1": "v3", "S2": "v2", "S3": "v1"})
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    unittest.main(verbosity=2)
