"""场景三: 进程重启恢复。

覆盖:
  * 任务已落盘、生成尚未完成时杀掉进程(SIGKILL), 重启后查询仍能
    找回任务, 并自动把生成跑完;
  * 重启后用原请求编号重试, 返回的还是同一个任务号;
  * 重新执行不产生第二份成功结果: generation 只增加一次、结果文件
    只有一份、proofread 内容不变;
  * 重启前已完成/已取消的任务保持终态, 不被重新生成;
  * 结果文件写了但状态没翻转的半完成状态, 重启后清理重来, 最终
    仍然只有一份结果。
"""

from __future__ import annotations

import tempfile
import time
import unittest
from pathlib import Path

from server_helper import ServerProcess


class RestartRecoveryTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(prefix="proof-restart-")
        self.data_dir = Path(self._tmp.name)
        # 生成耗时拉长到 2s, 保证有充足窗口在生成结束前杀掉进程。
        self.server = ServerProcess(
            self.data_dir, generation_seconds=2.0
        ).start()

    def tearDown(self) -> None:
        if self.server.proc is not None:
            self.server.stop()
        self._tmp.cleanup()

    def test_inflight_task_survives_kill_and_completes_once(self) -> None:
        _, body = self.server.submit(
            "restart-client", "req-inflight-1", "重启恢复测试  文本。。",
            expect=201,
        )
        task_id = body["task"]["task_id"]

        # 确认任务在旧进程里已经进入生成中, 但尚未完成。
        self.server.wait_for_status(task_id, ("RUNNING",))
        self.assertFalse(self.server.result_path(task_id).exists())

        # SIGKILL: 模拟进程在"任务已保存、生成未完成"时突然消失。
        self.server.kill()
        self.server.proc = None

        # 重启, 指向同一个数据目录。
        self.server = ServerProcess(
            self.data_dir, generation_seconds=0.3
        ).start()

        # 查询仍能找回该任务。
        task = self.server.get_task(task_id)
        self.assertEqual(task["task_id"], task_id)
        self.assertEqual(task["request_id"], "req-inflight-1")

        # 恢复后自动把生成跑完。
        task = self.server.wait_for_status(task_id, ("COMPLETED",))
        self.assertEqual(task["proofread_text"], "重启恢复测试 文本。")
        self.assertTrue(self.server.result_path(task_id).exists())
        self.assertEqual(len(list((self.data_dir / "results").glob("*.txt"))), 1)

        # 用原请求编号重试: 仍然是同一个任务号, 不新建。
        status, retry = self.server.submit(
            "restart-client", "req-inflight-1", "重启恢复测试  文本。。"
        )
        self.assertEqual(status, 200)
        self.assertFalse(retry["created"])
        self.assertEqual(retry["task"]["task_id"], task_id)

        # 重新执行没有产生第二份成功结果: 结果文件仍只有一份。
        # generation=2 表示旧进程与恢复后的新进程各尝试过一次生成,
        # 但成功完成(写结果文件)自始至终只发生了一次。
        self.assertEqual(len(list((self.data_dir / "results").glob("*.txt"))), 1)
        self.assertEqual(self.server.get_task(task_id)["generation"], 2)

    def test_terminal_tasks_are_not_regenerated_after_restart(self) -> None:
        # 一个已完成的任务。
        _, done_body = self.server.submit(
            "restart-client", "req-done", "已经完成的文本", expect=201
        )
        done_id = done_body["task"]["task_id"]
        self.server.wait_for_status(done_id, ("COMPLETED",))
        done_task = self.server.get_task(done_id)
        done_generation = done_task["generation"]
        done_result = self.server.result_path(done_id).read_text(encoding="utf-8")

        # 一个已取消的任务。
        _, cancel_body = self.server.submit(
            "restart-client", "req-cancel", "将被取消的文本", hold=True,
            expect=201,
        )
        cancel_id = cancel_body["task"]["task_id"]
        self.server.wait_for_status(cancel_id, ("HOLD",))
        self.server.request("POST", f"/tasks/{cancel_id}/cancel", expect=200)
        self.server.wait_for_status(cancel_id, ("CANCELLED",))

        self.server.kill()
        self.server.proc = None
        self.server = ServerProcess(
            self.data_dir, generation_seconds=0.3
        ).start()

        # 已完成任务原样保留, 没有重新生成。
        done_after = self.server.get_task(done_id)
        self.assertEqual(done_after["status"], "COMPLETED")
        self.assertEqual(done_after["generation"], done_generation)
        self.assertEqual(
            self.server.result_path(done_id).read_text(encoding="utf-8"),
            done_result,
        )

        # 已取消任务保持取消, 且重启后依然没有结果文件。
        cancel_after = self.server.get_task(cancel_id)
        self.assertEqual(cancel_after["status"], "CANCELLED")
        self.assertFalse(self.server.result_path(cancel_id).exists())
        dl_status, _ = self.server.request(
            "GET", f"/tasks/{cancel_id}/result"
        )
        self.assertEqual(dl_status, 409)

    def test_half_written_result_is_cleaned_and_rerun_once(self) -> None:
        """结果文件已写、状态未翻转的半完成状态: 重启后清理并重跑一次。"""
        _, body = self.server.submit(
            "restart-client", "req-half", "半完成状态文本", expect=201
        )
        task_id = body["task"]["task_id"]
        self.server.wait_for_status(task_id, ("RUNNING",))

        # 手工制造"文件已写但状态还停在 RUNNING"的现场。
        result_path = self.server.result_path(task_id)
        result_path.write_text("旧进程残留的半成品", encoding="utf-8")
        self.assertTrue(result_path.exists())
        self.assertEqual(self.server.get_task(task_id)["status"], "RUNNING")

        self.server.kill()
        self.server.proc = None
        self.server = ServerProcess(
            self.data_dir, generation_seconds=0.3
        ).start()

        task = self.server.wait_for_status(task_id, ("COMPLETED",))
        # 残留被清理, 最终只留下重新生成的那一份。
        self.assertEqual(
            self.server.result_path(task_id).read_text(encoding="utf-8"),
            task["proofread_text"],
        )
        self.assertNotEqual(
            self.server.result_path(task_id).read_text(encoding="utf-8"),
            "旧进程残留的半成品",
        )
        self.assertEqual(len(list((self.data_dir / "results").glob("*.txt"))), 1)

    def test_idempotency_record_survives_missing_task_file(self) -> None:
        """幂等记录在、任务文件丢失(极窄崩溃窗口): 重启后按记录补回。"""
        _, body = self.server.submit(
            "restart-client", "req-orphan", "孤儿幂等记录文本", expect=201
        )
        task_id = body["task"]["task_id"]
        self.server.wait_for_status(task_id, ("RUNNING",))

        # 删掉任务文件, 保留幂等记录与请求原文。
        (self.data_dir / "tasks" / f"{task_id}.json").unlink()
        self.server.kill()
        self.server.proc = None
        self.server = ServerProcess(
            self.data_dir, generation_seconds=0.3
        ).start()

        # 用原请求编号重试, 任务号必须保持不变。
        status, retry = self.server.submit(
            "restart-client", "req-orphan", "孤儿幂等记录文本", expect=200
        )
        self.assertEqual(retry["task"]["task_id"], task_id)
        task = self.server.wait_for_status(task_id, ("COMPLETED",))
        self.assertEqual(task["proofread_text"], "孤儿幂等记录文本")
        self.assertTrue(self.server.result_path(task_id).exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)
