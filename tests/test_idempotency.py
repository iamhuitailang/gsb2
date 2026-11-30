"""场景一: 并发重复提交。

覆盖:
  * 同一 (client_id, request_id) 的两个请求同时到达, 只产生一个任务;
  * 串行重试返回同一个任务号(200, created=false);
  * 相同请求编号但输入不同, 明确返回 409。
"""

from __future__ import annotations

import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from server_helper import ServerProcess


class IdempotencyTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(prefix="proof-idem-")
        self.data_dir = Path(self._tmp.name)
        self.server = ServerProcess(self.data_dir).start()

    def tearDown(self) -> None:
        self.server.stop()
        self._tmp.cleanup()

    def test_concurrent_duplicate_submissions_create_one_task(self) -> None:
        client = "client-A"
        request_id = "req-concurrent-1"
        text = "这是一份需要校对的  文本。。"

        # 16 个请求同一时刻打到服务上。
        with ThreadPoolExecutor(max_workers=16) as pool:
            responses = list(
                pool.map(
                    lambda _: self.server.submit(client, request_id, text),
                    range(16),
                )
            )

        statuses = [status for status, _ in responses]
        self.assertEqual(set(statuses), {200, 201})
        created = [payload for status, payload in responses if status == 201]
        reused = [payload for status, payload in responses if status == 200]
        self.assertEqual(len(created), 1, f"应只有一个请求真正建任务, 实际: {statuses}")
        self.assertEqual(len(reused), 15)

        task_ids = {payload["task"]["task_id"] for _, payload in responses}
        self.assertEqual(len(task_ids), 1, "所有响应必须指向同一个任务号")

        # 磁盘上也只允许有一份幂等记录和一个任务文件。
        self.assertEqual(len(list((self.data_dir / "idem").glob("*.json"))), 1)
        self.assertEqual(len(list((self.data_dir / "tasks").glob("*.json"))), 1)

        task_id = task_ids.pop()
        task = self.server.wait_for_status(task_id, ("COMPLETED",))
        self.assertTrue(self.server.result_path(task_id).exists())
        self.assertEqual(task["proofread_text"], "这是一份需要校对的 文本。")

    def test_serial_retry_returns_same_task_id(self) -> None:
        status1, body1 = self.server.submit(
            "client-B", "req-retry-1", "第一段文本", expect=201
        )
        task_id = body1["task"]["task_id"]

        # 隔一会儿再用完全相同的请求编号重试。
        status2, body2 = self.server.submit(
            "client-B", "req-retry-1", "第一段文本", expect=200
        )
        self.assertFalse(body2["created"])
        self.assertEqual(body2["task"]["task_id"], task_id)

        # 任务正常完成后再重试, 拿到的仍是同一个已完成任务。
        self.server.wait_for_status(task_id, ("COMPLETED",))
        status3, body3 = self.server.submit(
            "client-B", "req-retry-1", "第一段文本", expect=200
        )
        self.assertEqual(body3["task"]["task_id"], task_id)
        self.assertEqual(body3["task"]["status"], "COMPLETED")

        # 同样只落了一份结果文件。
        self.assertEqual(len(list((self.data_dir / "results").glob("*.txt"))), 1)

    def test_same_request_id_with_different_input_is_rejected(self) -> None:
        _, body_first = self.server.submit(
            "client-C", "req-conflict-1", "原始输入", expect=201
        )
        first_task_id = body_first["task"]["task_id"]

        status, body = self.server.submit(
            "client-C", "req-conflict-1", "被偷换过的另一份输入"
        )
        self.assertEqual(status, 409)
        self.assertIn("不同的输入", body["error"])  # type: ignore[index]

        # 不同发起方使用相同请求编号互不干扰。
        status_other, body_other = self.server.submit(
            "client-D", "req-conflict-1", "另一个发起方的输入", expect=201
        )
        self.assertEqual(status_other, 201)
        self.assertNotEqual(body_other["task"]["task_id"], first_task_id)


if __name__ == "__main__":
    unittest.main(verbosity=2)
