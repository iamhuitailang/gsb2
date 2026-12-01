"""Store 层单元测试: 幂等、并行无交叉、废号不重分、补打计数、崩溃重开恢复。"""

from __future__ import annotations

import json
import os
import sys
import tempfile
import threading
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from numbersvc.store import (  # noqa: E402
    STATUS_VOIDED,
    ConflictError,
    Store,
    make_code,
)


class StoreTestBase(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(prefix="sns-test-")
        self.db = Path(self._tmp.name) / "numbers.db"
        self.store = Store(self.db)
        self.store.create_batch("B1", "测试批")

    def tearDown(self) -> None:
        self.store.close()
        self._tmp.cleanup()

    def reopen(self) -> Store:
        self.store.close()
        self.store = Store(self.db)
        self.store.create_batch("B1", "测试批")  # 已存在 => 幂等返回
        return self.store


class AllocationTests(StoreTestBase):
    def test_single_group_contiguous_and_fields(self) -> None:
        a = self.store.allocate("B1", 3, "土壤样品", key="k1")
        self.assertFalse(a["replayed"])
        self.assertEqual(a["start_seq"], 1)
        self.assertEqual(a["end_seq"], 3)
        self.assertEqual([n["code"] for n in a["numbers"]], ["B1-0001", "B1-0002", "B1-0003"])
        for n in a["numbers"]:
            self.assertEqual(n["purpose"], "土壤样品")
            self.assertEqual(n["content"], "土壤样品")  # content 缺省 = purpose
            self.assertEqual(n["status"], "active")
            self.assertEqual(n["reprint_count"], 0)
            self.assertTrue(n["first_allocated_at"])

    def test_idempotent_key_returns_same_group(self) -> None:
        a1 = self.store.allocate("B1", 2, "用途A", content="内容A", key="dup")
        a2 = self.store.allocate("B1", 2, "用途A", content="内容A", key="dup")
        self.assertTrue(a2["replayed"])
        self.assertEqual([n["code"] for n in a2["numbers"]], [n["code"] for n in a1["numbers"]])
        batches = {b["code"]: b for b in self.store.list_batches()}
        self.assertEqual(batches["B1"]["total"], 2)  # 没有多消耗号码
        self.assertEqual(batches["B1"]["next_seq"], 3)

    def test_same_key_different_params_conflicts(self) -> None:
        self.store.allocate("B1", 2, "用途A", key="dup2")
        with self.assertRaises(ConflictError) as ctx:
            self.store.allocate("B1", 3, "用途A", key="dup2")
        self.assertEqual(ctx.exception.code, "IDEMPOTENCY_KEY_MISMATCH")

    def test_failed_batch_is_atomic_no_rows(self) -> None:
        with self.assertRaises(Exception):
            self.store.allocate("NOPE", 2, "x", key="bad-batch")
        with self.assertRaises(Exception):
            self.store.allocate("B1", 0, "x", key="bad-qty")
        self.assertEqual(self.store.list_numbers("B1")["total"], 0)
        self.assertEqual(self.store.list_allocations(), [])

    def test_parallel_allocations_disjoint(self) -> None:
        results: list[dict] = []
        errors: list[BaseException] = []

        def worker(key: str, qty: int) -> None:
            try:
                results.append(self.store.allocate("B1", qty, f"用途-{key}", key=key))
            except BaseException as exc:  # noqa: BLE001
                errors.append(exc)

        threads = [threading.Thread(target=worker, args=(f"p{i}", 5)) for i in range(6)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertFalse(errors, errors)
        seqs: list[int] = []
        for a in results:
            self.assertEqual(a["qty"], 5)
            group = [n["seq"] for n in a["numbers"]]
            self.assertEqual(group, list(range(group[0], group[-1] + 1)))  # 组内连续
            seqs.extend(group)
        self.assertEqual(sorted(seqs), list(range(1, 31)))  # 30 个号无交叉

    def test_parallel_same_key_single_group(self) -> None:
        results: list[dict] = []

        def worker() -> None:
            results.append(self.store.allocate("B1", 4, "同标记并发", key="race-key"))

        threads = [threading.Thread(target=worker) for _ in range(8)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        codes = {tuple(n["code"] for n in r["numbers"]) for r in results}
        self.assertEqual(len(codes), 1)  # 所有线程拿到同一组
        self.assertEqual(self.store.list_numbers("B1")["total"], 4)


class VoidAndReprintTests(StoreTestBase):
    def setUp(self) -> None:
        super().setUp()
        self.a = self.store.allocate("B1", 4, "检测用途", content="打印内容-X", key="main")
        self.void_code = self.a["numbers"][1]["code"]

    def test_void_keeps_history_and_never_reassigns(self) -> None:
        res = self.store.void_number(self.void_code, reason="标签模糊")
        self.assertTrue(res["changed"])
        detail = self.store.get_number(self.void_code)
        self.assertEqual(detail["status"], STATUS_VOIDED)
        self.assertEqual(detail["void_reason"], "标签模糊")
        self.assertEqual([e["type"] for e in detail["history"]], ["allocated", "voided"])

        # 再次废弃是幂等的
        again = self.store.void_number(self.void_code)
        self.assertFalse(again["changed"])

        # 新申请跳过废号占用的序号: 下一组从 5 开始, 废号仍是 B1-0002
        nxt = self.store.allocate("B1", 2, "新用途", key="after-void")
        self.assertEqual([n["code"] for n in nxt["numbers"]], ["B1-0005", "B1-0006"])
        self.assertIsNotNone(self.store.get_number("B1-0002"))
        batches = {b["code"]: b for b in self.store.list_batches()}
        self.assertEqual(batches["B1"]["voided"], 1)
        self.assertEqual(batches["B1"]["next_seq"], 7)

    def test_reprint_active_returns_original_content_and_counts(self) -> None:
        code = self.a["numbers"][0]["code"]
        status, body = self.store.reprint_number(code, key="rp1")
        self.assertEqual(status, 200)
        self.assertTrue(body["ok"])
        self.assertEqual(body["reprint"]["reprint_count"], 1)
        self.assertEqual(body["reprint"]["purpose"], "检测用途")
        self.assertEqual(body["reprint"]["content"], "打印内容-X")  # 原内容

        # 同补打标记重放: 返回第一次结果, 计数不重复增加
        status2, body2 = self.store.reprint_number(code, key="rp1")
        self.assertEqual(status2, 200)
        self.assertTrue(body2["replayed"])
        self.assertEqual(body2["reprint"]["reprint_count"], 1)

        # 无标记再补一次 => 计数 2
        _, body3 = self.store.reprint_number(code)
        self.assertEqual(body3["reprint"]["reprint_count"], 2)
        detail = self.store.get_number(code)
        self.assertEqual(detail["reprint_count"], 2)
        self.assertEqual(
            [e["type"] for e in detail["history"] if e["type"] == "reprinted"],
            ["reprinted", "reprinted"],
        )

    def test_reprint_voided_has_explicit_result(self) -> None:
        self.store.void_number(self.void_code, reason="测试废号")
        status, body = self.store.reprint_number(self.void_code, key="rp-void")
        self.assertEqual(status, 409)
        self.assertFalse(body["ok"])
        self.assertEqual(body["error"], "NUMBER_VOIDED")
        detail = self.store.get_number(self.void_code)
        self.assertEqual(detail["reprint_count"], 0)  # 失败补打不计次数
        self.assertIn("reprint_rejected", [e["type"] for e in detail["history"]])

        # 同一补打标记重试 => 同样的明确拒绝
        status2, body2 = self.store.reprint_number(self.void_code, key="rp-void")
        self.assertEqual(status2, 409)
        self.assertEqual(body2["error"], "NUMBER_VOIDED")
        self.assertTrue(body2["replayed"])


class CrashRecoveryTests(StoreTestBase):
    def test_commit_survives_reopen_and_key_replay(self) -> None:
        # 模拟「已提交但回应未返回」: allocate 正常提交后进程被 kill;
        # 这里直接关闭连接并以同一路径重新打开 Store(等价于重启)。
        a = self.store.allocate("B1", 3, "断线前申请", content="C", key="crash-alloc")
        codes = [n["code"] for n in a["numbers"]]
        self.reopen()

        # 重启后能查出已发生的操作
        got = self.store.get_allocation("crash-alloc")
        self.assertIsNotNone(got)
        self.assertEqual([n["code"] for n in got["numbers"]], codes)

        # 带同一标记再申请 => 原组, 不消耗新号
        replay = self.store.allocate("B1", 3, "断线前申请", content="C", key="crash-alloc")
        self.assertTrue(replay["replayed"])
        self.assertEqual([n["code"] for n in replay["numbers"]], codes)
        self.assertEqual(self.store.list_numbers("B1")["total"], 3)
        self.assertEqual(self.store.list_batches()[0]["next_seq"], 4)

        # 补打中断同理: 提交计数后重开, 同标记重试不重复计数
        code = codes[0]
        status, body = self.store.reprint_number(code, key="crash-rp")
        self.assertEqual(status, 200)
        self.assertEqual(body["reprint"]["reprint_count"], 1)
        self.reopen()
        status2, body2 = self.store.reprint_number(code, key="crash-rp")
        self.assertEqual(status2, 200)
        self.assertTrue(body2["replayed"])
        self.assertEqual(self.store.get_number(code)["reprint_count"], 1)

    def test_sqlite_file_is_valid_and_rows_persist(self) -> None:
        self.store.allocate("B1", 1, "持久化", key="persist")
        self.store.close()
        # 绕过 Store 直接用 sqlite3 读, 确认文件真实落盘
        import sqlite3

        conn = sqlite3.connect(self.db)
        try:
            n = conn.execute("SELECT COUNT(*) FROM numbers").fetchone()[0]
            k = conn.execute("SELECT key FROM allocations").fetchall()
        finally:
            conn.close()
        self.assertEqual(n, 1)
        self.assertEqual(k, [("persist",)])
        self.assertIn("numbers.db", os.listdir(self._tmp.name))


if __name__ == "__main__":
    unittest.main(verbosity=2)
