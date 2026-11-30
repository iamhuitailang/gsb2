"""场景二: 取消刚好撞上生成结束。

任务以 HOLD 方式提交, 生成线程停在"生成完毕、即将落结果"的临界点上;
/race 接口让取消线程与完成线程在同一道屏障后同时抢同一把任务锁。

不论谁抢到锁, 最终状态必须是确定的单一终态, 且满足不变量:
  * COMPLETED -> 结果文件恰好一份, 可下载;
  * CANCELLED -> 没有任何结果文件, 下载接口明确报错。
随后再放行原生成线程, 验证迟到的完成动作不会制造第二份结果。
"""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from server_helper import ServerProcess


class CancelCompletionRaceTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(prefix="proof-race-")
        self.data_dir = Path(self._tmp.name)
        # 生成耗时调短, 但本用例主要靠 HOLD 挂起, 不依赖时长。
        self.server = ServerProcess(self.data_dir, generation_seconds=0.2).start()

    def tearDown(self) -> None:
        self.server.stop()
        self._tmp.cleanup()

    def _submit_held_task(self, request_id: str) -> str:
        _, body = self.server.submit(
            "race-client", request_id, "撞车测试文本。。", hold=True, expect=201
        )
        task_id = body["task"]["task_id"]
        self.server.wait_for_status(task_id, ("HOLD",))
        return task_id

    def test_race_has_single_deterministic_terminal_state(self) -> None:
        winners: dict[str, int] = {}
        completed_files = 0
        for round_no in range(10):
            task_id = self._submit_held_task(f"race-{round_no}")

            status, body = self.server.request(
                "POST", f"/tasks/{task_id}/race", expect=200
            )
            outcomes = body["outcomes"]  # type: ignore[index]
            task = body["task"]  # type: ignore[index]

            # 恰好一方获胜, 另一方明确输掉。
            won = [name for name, result in outcomes.items() if result == "won"]
            self.assertEqual(len(won), 1, f"撞车结果不唯一: {outcomes}")
            winner = won[0]
            winners[winner] = winners.get(winner, 0) + 1
            if winner == "finish":
                completed_files += 1

            result_file = self.server.result_path(task_id)
            if winner == "finish":
                self.assertEqual(task["status"], "COMPLETED")
                self.assertTrue(result_file.exists(), "完成方获胜必须有结果文件")
                # 下载接口可用且内容正确。
                self.server.request(
                    "GET", f"/tasks/{task_id}/result", expect=200
                )
            else:
                self.assertEqual(task["status"], "CANCELLED")
                self.assertFalse(
                    result_file.exists(), "取消方获胜时结果文件必须不存在"
                )
                dl_status, _ = self.server.request(
                    "GET", f"/tasks/{task_id}/result"
                )
                self.assertEqual(dl_status, 409)

            # 原生成线程被放行后会再尝试一次 finish: 终态之后的迟到
            # 完成必须是幂等的, 状态和文件都不能再变化。
            final = self.server.wait_for_status(
                task_id, ("COMPLETED", "CANCELLED")
            )
            self.assertEqual(final["status"], task["status"])
            self.assertEqual(result_file.exists(), winner == "finish")

            # 全局不变量: 磁盘上结果文件数始终等于完成任务数。
            self.assertEqual(
                len(list((self.data_dir / "results").glob("*.txt"))),
                completed_files,
            )

        # 10 轮里两种时序都应该实际出现过(屏障对齐后锁竞争是随机的);
        # 即便调度极端偏向一方, 上面的不变量断言也已覆盖正确性,
        # 这里仅打印分布, 便于人工观察撞车确实在两种方向上发生。
        print(f"\n撞车获胜方分布(10 轮): {winners}")

    def test_cancel_before_finish_leaves_no_downloadable_file(self) -> None:
        """不经过 /race 的普通时序: 先取消, 生成线程结束时的完成被拒绝。"""
        task_id = self._submit_held_task("cancel-first")
        self.server.request("POST", f"/tasks/{task_id}/cancel", expect=200)

        # cancel 会唤醒挂起的生成线程; 它醒来后走 finish, 被状态机以
        # CANCELLED 终态拒绝。等待终态落定后检查磁盘不变量。
        task = self.server.wait_for_status(task_id, ("CANCELLED",))
        self.assertFalse(self.server.result_path(task_id).exists())
        self.assertIsNone(task["result_file"])

        # 取消是幂等的, 再取消一次仍然是 CANCELLED, 依旧没有文件;
        # 对已取消任务调放行接口也应明确报错而不是悄悄成功。
        self.server.request("POST", f"/tasks/{task_id}/cancel", expect=200)
        self.server.request("POST", f"/tasks/{task_id}/release", expect=409)
        self.assertFalse(self.server.result_path(task_id).exists())

    def test_finish_then_cancel_is_rejected_and_file_remains(self) -> None:
        """反向时序: 放行让任务先完成, 随后取消必须被拒绝, 文件保留。"""
        task_id = self._submit_held_task("finish-first")
        self.server.request("POST", f"/tasks/{task_id}/release", expect=200)
        task = self.server.wait_for_status(task_id, ("COMPLETED",))
        self.assertTrue(self.server.result_path(task_id).exists())

        status, _ = self.server.request("POST", f"/tasks/{task_id}/cancel")
        self.assertEqual(status, 409)
        # 完成结果不受影响, 仍然只有一份文件。
        self.assertEqual(self.server.get_task(task_id)["status"], "COMPLETED")
        self.assertTrue(self.server.result_path(task_id).exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)
