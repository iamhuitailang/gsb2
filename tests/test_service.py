"""并发补录 / 确认的端到端测试。

用真实的 HTTP 服务 + 临时 SQLite 文件, 两个线程扮演"两个人"同时操作。
"""

from __future__ import annotations

import json
import os
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from typing import Any

from app.server import make_server
from app.store import Store


class ServerHarness:
    def __init__(self, db_path: str):
        self.server = make_server("127.0.0.1", 0, db_path)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    def __enter__(self) -> "ServerHarness":
        self.thread.start()
        return self

    def __exit__(self, *exc: Any) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.server.api.store.close()
        self.thread.join(timeout=5)

    def request(self, method: str, path: str, body: dict[str, Any] | None = None,
                timeout: float = 30.0) -> tuple[int, Any]:
        data = json.dumps(body).encode("utf-8") if body is not None else None
        req = urllib.request.Request(
            f"http://127.0.0.1:{self.port}{path}", data=data, method=method,
            headers={"Content-Type": "application/json"} if data is not None else {})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read().decode("utf-8"))

    # 便捷封装
    def propose(self, sample: str, revises: int, value: float, reason: str,
                operator: str, request_id: str | None = None):
        return self.request("POST", f"/api/samples/{sample}/supplements", {
            "revises_record_id": revises,
            "value_g": value,
            "measured_at": "2026-11-30T09:00:00Z",
            "reason": reason,
            "operator": operator,
            "request_id": request_id,
        })

    def confirm(self, record_id: int, operator: str, request_id: str | None = None):
        return self.request("POST", f"/api/records/{record_id}/confirm", {
            "operator": operator, "request_id": request_id})

    def public(self, sample: str):
        return self.request("GET", f"/api/samples/{sample}/public")

    def full(self, sample: str):
        return self.request("GET", f"/api/samples/{sample}/full")


def original_id(harness: ServerHarness, sample: str) -> int:
    status, body = harness.full(sample)
    assert status == 200, body
    return body["records"][0]["record_id"]


class ServiceTestCase(unittest.TestCase):
    def setUp(self) -> None:
        fd, self.db_path = tempfile.mkstemp(prefix="weigh-test-", suffix=".sqlite3")
        os.close(fd)
        self.harness = ServerHarness(self.db_path)
        self.harness.__enter__()

    def tearDown(self) -> None:
        self.harness.__exit__(None, None, None)
        for suffix in ("", "-wal", "-shm"):
            try:
                os.unlink(self.db_path + suffix)
            except OSError:
                pass


class PublicQueryTests(ServiceTestCase):
    def test_pending_and_withdrawn_values_never_leak(self) -> None:
        orig = original_id(self.harness, "SAMPLE-A")
        status, body = self.harness.propose("SAMPLE-A", orig, 49.97, "复核偏差", "李雷")
        self.assertEqual(status, 201, body)
        pending_id = body["record_id"]
        status, body = self.harness.propose("SAMPLE-A", orig, 49.95, "再复核", "韩梅")
        self.assertEqual(status, 201, body)
        withdrawn_id = body["record_id"]

        status, body = self.harness.request(
            "POST", f"/api/records/{withdrawn_id}/withdraw", {"operator": "韩梅"})
        self.assertEqual(status, 200, body)

        status, public = self.harness.public("SAMPLE-A")
        self.assertEqual(status, 200, public)
        # 公开视图只有原始称重, 待确认/撤回的值都不可见。
        self.assertEqual(public["effective"]["record_id"], orig)
        self.assertEqual(public["effective"]["value_g"], 50.0)
        visible_ids = {r["record_id"] for r in public["history"]}
        self.assertEqual(visible_ids, {orig})
        self.assertNotIn(pending_id, visible_ids)
        self.assertNotIn(withdrawn_id, visible_ids)

        # 内部视图可以看到待确认与撤回记录, 但字段上区分得很清楚。
        status, full = self.harness.full("SAMPLE-A")
        by_id = {r["record_id"]: r for r in full["records"]}
        self.assertEqual(by_id[pending_id]["status"], "pending")
        self.assertEqual(by_id[withdrawn_id]["status"], "withdrawn")

    def test_public_query_after_confirm_shows_effective_and_reason(self) -> None:
        orig = original_id(self.harness, "SAMPLE-A")
        status, body = self.harness.propose("SAMPLE-A", orig, 49.97, "天平复位后复称", "李雷")
        self.assertEqual(status, 201, body)
        new_id = body["record_id"]
        status, body = self.harness.confirm(new_id, "班长")
        self.assertEqual(status, 201, body)

        status, public = self.harness.public("SAMPLE-A")
        self.assertEqual(status, 200, public)
        eff = public["effective"]
        self.assertEqual(eff["record_id"], new_id)
        self.assertEqual(eff["value_g"], 49.97)
        self.assertEqual(eff["measured_at"], "2026-11-30T09:00:00Z")
        self.assertEqual(eff["reason"], "天平复位后复称")
        self.assertEqual(eff["revision_of"]["original_record_id"], orig)
        self.assertAlmostEqual(eff["revision_of"]["delta_g"], -0.03)
        history = {r["record_id"]: r for r in public["history"]}
        self.assertTrue(history[orig]["current"] is False)
        self.assertEqual(history[orig]["superseded_by"], new_id)
        self.assertTrue(history[new_id]["current"] is True)


class ConcurrencyTests(ServiceTestCase):
    def test_two_supplements_from_same_record_race_confirmation(self) -> None:
        orig = original_id(self.harness, "SAMPLE-A")
        # 两个补录从同一原始记录发起, 都成功留档为待确认。
        s1, b1 = self.harness.propose("SAMPLE-A", orig, 49.97, "复称一", "李雷")
        s2, b2 = self.harness.propose("SAMPLE-A", orig, 49.95, "复称二", "韩梅")
        self.assertEqual((s1, s2), (201, 201), (b1, b2))
        id1, id2 = b1["record_id"], b2["record_id"]

        # 两个人同时确认各自的补录。
        barrier = threading.Barrier(2)

        def do_confirm(rid: int, who: str):
            barrier.wait()
            return rid, self.harness.confirm(rid, who)

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda args: do_confirm(*args),
                                    [(id1, "李雷"), (id2, "韩梅")]))

        statuses = {rid: status for rid, (status, _) in results}
        successes = [rid for rid, (status, _) in results if status == 201]
        self.assertEqual(len(successes), 1,
                         f"必须恰好一条确认成功, 实际: {statuses}")
        winner = successes[0]
        loser = id1 if winner == id2 else id2
        self.assertEqual(statuses[loser], 409)

        status, public = self.harness.public("SAMPLE-A")
        self.assertEqual(status, 200, public)
        self.assertEqual(public["effective"]["record_id"], winner)
        # 公开历史里只有原始记录和胜者, 败者不会以任何形式出现在公开视图。
        self.assertEqual({r["record_id"] for r in public["history"]}, {orig, winner})

        # 留档完整: 两条补录都在, 败者是 rejected 并被写明原因。
        status, full = self.harness.full("SAMPLE-A")
        by_id = {r["record_id"]: r for r in full["records"]}
        self.assertEqual(by_id[id1]["status"] in {"pending", "rejected"}, True)
        self.assertEqual(by_id[id2]["status"] in {"pending", "rejected"}, True)
        self.assertEqual(by_id[loser]["status"], "rejected")
        self.assertEqual(by_id[winner]["status"], "confirmed")

    def test_two_supplements_same_request_id_confirmed_twice(self) -> None:
        orig = original_id(self.harness, "SAMPLE-A")
        _, b1 = self.harness.propose("SAMPLE-A", orig, 49.97, "复称一", "李雷")
        _, b2 = self.harness.propose("SAMPLE-A", orig, 49.95, "复称二", "韩梅")

        # 先确认一条。
        s, body = self.harness.confirm(b1["record_id"], "班长", request_id="REQ-CONFIRM-1")
        self.assertEqual(s, 201, body)
        # 同一请求编号重复确认: 不增加记录, 也不改变状态。
        _, before = self.harness.full("SAMPLE-A")
        s, again = self.harness.confirm(b1["record_id"], "班长", request_id="REQ-CONFIRM-1")
        self.assertEqual(s, 200, again)
        self.assertTrue(again["duplicate"])
        _, after = self.harness.full("SAMPLE-A")
        self.assertEqual(len(after["records"]), len(before["records"]))
        self.assertEqual(after["effective_record_id"], before["effective_record_id"])

        # 另一条补录仍在待确认, 且确认它会被判定为链失效。
        s, body = self.harness.confirm(b2["record_id"], "班长")
        self.assertEqual(s, 409, body)
        self.assertEqual(body["error"], "CHAIN_STALE")
        status, public = self.harness.public("SAMPLE-A")
        self.assertEqual(public["effective"]["record_id"], b1["record_id"])

    def test_withdraw_only_affects_itself(self) -> None:
        orig = original_id(self.harness, "SAMPLE-A")
        _, b1 = self.harness.propose("SAMPLE-A", orig, 49.97, "复称一", "李雷")
        _, b2 = self.harness.propose("SAMPLE-A", orig, 49.95, "复称二", "韩梅")

        s, body = self.harness.request("POST", f"/api/records/{b1['record_id']}/withdraw",
                                       {"operator": "李雷"})
        self.assertEqual(s, 200, body)
        self.assertEqual(body["record"]["status"], "withdrawn")

        # 另一条不受影响, 仍可确认。
        s, body = self.harness.confirm(b2["record_id"], "班长")
        self.assertEqual(s, 201, body)
        status, public = self.harness.public("SAMPLE-A")
        self.assertEqual(public["effective"]["record_id"], b2["record_id"])

        # 撤回一条已生效的确认追认记录必须被拒绝(它不在 pending)。
        s, body = self.harness.request("POST", f"/api/records/{b2['record_id']}/withdraw", {})
        self.assertEqual(s, 409, body)
        self.assertEqual(body["error"], "NOT_PENDING")


class RestartTests(ServiceTestCase):
    def test_pending_and_history_survive_restart(self) -> None:
        orig = original_id(self.harness, "SAMPLE-A")
        _, b1 = self.harness.propose("SAMPLE-A", orig, 49.97, "复称一", "李雷")
        _, b2 = self.harness.propose("SAMPLE-A", orig, 49.95, "复称二", "韩梅")
        s, _ = self.harness.confirm(b1["record_id"], "班长")
        self.assertEqual(s, 201)
        _, b3 = self.harness.propose("SAMPLE-A", b1["record_id"], 49.90, "二次复称", "王岚")
        self.assertEqual(b3["status"], "pending")

        # 关闭服务, 用同一数据库重启。
        self.harness.__exit__(None, None, None)
        self.harness = ServerHarness(self.db_path)
        self.harness.__enter__()

        status, public = self.harness.public("SAMPLE-A")
        self.assertEqual(status, 200, public)
        self.assertEqual(public["effective"]["record_id"], b1["record_id"])
        self.assertEqual(public["effective"]["reason"], "复称一")
        self.assertEqual([r["record_id"] for r in public["history"]], [orig, b1["record_id"]])

        status, full = self.harness.full("SAMPLE-A")
        by_id = {r["record_id"]: r for r in full["records"]}
        self.assertEqual(by_id[b2["record_id"]]["status"], "pending")
        self.assertEqual(by_id[b3["record_id"]]["status"], "pending")
        self.assertEqual(full["effective_record_id"], b1["record_id"])

        # 重启后仍可继续确认待确认项。
        s, body = self.harness.confirm(b3["record_id"], "班长")
        self.assertEqual(s, 201, body)
        status, public = self.harness.public("SAMPLE-A")
        self.assertEqual(public["effective"]["value_g"], 49.90)


class StoreLevelTests(unittest.TestCase):
    """不经过 HTTP, 直接验证持久化层的关键不变量。"""

    def setUp(self) -> None:
        fd, self.db_path = tempfile.mkstemp(prefix="weigh-store-", suffix=".sqlite3")
        os.close(fd)
        self.store = Store(self.db_path)
        self.store.ensure_seeded()

    def tearDown(self) -> None:
        self.store.close()
        for suffix in ("", "-wal", "-shm"):
            try:
                os.unlink(self.db_path + suffix)
            except OSError:
                pass

    def test_original_cannot_be_directly_revised_after_effective_supplement(self) -> None:
        orig = self.store.get_sample_full("SAMPLE-A")["records"][0]["record_id"]
        supplement = self.store.propose("SAMPLE-A", orig, 49.97, "2026-11-30T09:00:00Z",
                                        "复称", "李雷")
        self.store.confirm(supplement["record_id"], "班长")
        with self.assertRaises(Exception) as ctx:
            self.store.propose("SAMPLE-A", orig, 49.95, "2026-11-30T09:05:00Z", "再改", "韩梅")
        self.assertEqual(getattr(ctx.exception, "code", None), "ROOT_STALE")

    def test_supplement_requires_reason(self) -> None:
        orig = self.store.get_sample_full("SAMPLE-A")["records"][0]["record_id"]
        with self.assertRaises(Exception) as ctx:
            self.store.propose("SAMPLE-A", orig, 49.97, "2026-11-30T09:00:00Z", "  ", "李雷")
        self.assertEqual(getattr(ctx.exception, "code", None), "REASON_REQUIRED")


if __name__ == "__main__":
    unittest.main()
