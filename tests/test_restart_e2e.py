"""要求 5：服务重启持久化，以及并发修订、分页途中写入、旧位置过期的端到端核对。"""

import tempfile
import threading
import unittest

from tests.support import ServerProcess, drain_all


class RestartTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.server = ServerProcess(self._tmp.name).start()

    def tearDown(self):
        self.server.stop()
        self._tmp.cleanup()

    def test_state_survives_restart(self):
        # 重启前再写一条并记住位置
        status, doc_before = self.server.get("/documents/product-doc")
        status, rev = self.server.post(
            "/documents/product-doc/revisions",
            {"base_seq": doc_before["current_seq"], "author": "ivy",
             "edits": [{"position": 0, "delete": 0, "replace": "重启前写入\n"}]},
        )
        self.assertEqual(status, 201)
        last_seq = rev["seq"]

        # 重启：同一个 db 文件、同一个端口，新进程
        self.server = self.server.restart()

        status, health = self.server.get("/health")
        self.assertEqual(health, {"status": "ok"})

        # 文档、当前版本、全文都还在
        status, doc_after = self.server.get("/documents/product-doc")
        self.assertEqual(doc_after["current_seq"], last_seq)
        self.assertEqual(doc_after["content"], rev["content"])
        self.assertTrue(doc_after["content"].startswith("重启前写入\n"))

        # 修订日志完整，续读位置依然有效
        status, page = self.server.read_revisions("product-doc", after=last_seq - 1, limit=10)
        self.assertEqual([r["seq"] for r in page["revisions"]], [last_seq])
        self.assertEqual(page["revisions"][0]["author"], "ivy")

        # 重启后还能继续写，序号接着涨而不是重头开始
        status, rev2 = self.server.post(
            "/documents/product-doc/revisions",
            {"base_seq": last_seq, "author": "ivy",
             "edits": [{"position": 0, "delete": 0, "replace": "重启后写入\n"}]},
        )
        self.assertEqual(rev2["seq"], last_seq + 1)

        _, after, reset, text = drain_all(self.server, "product-doc", page_size=2)
        self.assertFalse(reset)
        self.assertEqual(after, last_seq + 1)
        self.assertEqual(text, rev2["content"])

    def test_retention_state_survives_restart(self):
        self.server.post("/documents/product-doc/retention", {"retain": 2})
        status, before = self.server.get("/documents/product-doc")
        self.assertEqual(before["oldest_seq"], 5)

        self.server = self.server.restart()
        status, after = self.server.get("/documents/product-doc")
        self.assertEqual(after["retain"], 2)
        self.assertEqual(after["oldest_seq"], 5)
        self.assertEqual(after["content"], before["content"])

        # 重启后旧位置仍然返回快照重置
        status, reset = self.server.read_revisions("product-doc", after=1, limit=10)
        self.assertTrue(reset["reset"])
        self.assertEqual(reset["new_after"], 5)


class EndToEndTest(unittest.TestCase):
    """把所有场景串起来：并发写 -> 分页追 -> 缩短保留期 -> 过期重置 -> 重启 -> 读全量核对。"""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.server = ServerProcess(self._tmp.name).start()

    def tearDown(self):
        self.server.stop()
        self._tmp.cleanup()

    def test_full_lifecycle_matches_current_document(self):
        # 1) 两个客户端并发基于同一版本写不同位置（一个文首、一个文末，不重叠）
        status, doc = self.server.get("/documents/product-doc")
        base = doc["current_seq"]
        tail = len(doc["content"])

        barrier = threading.Barrier(2)
        results = []

        def client(marker, position):
            barrier.wait()  # 尽量让两个请求同时发出
            status, body = self.server.post(
                "/documents/product-doc/revisions",
                {"base_seq": base, "author": marker,
                 "edits": [{"position": position, "delete": 0, "replace": marker}]},
            )
            results.append((status, body))

        t1 = threading.Thread(target=client, args=("【客户端A】", 0))
        t2 = threading.Thread(target=client, args=("【客户端B】", tail))
        t1.start(); t2.start()
        t1.join(); t2.join()
        self.assertTrue(all(status == 201 for status, _ in results))

        # 2) 分页追平（小页大小模拟翻页途中持续有新写入）
        after = 0
        collected = []
        while True:
            status, page = self.server.read_revisions("product-doc", after, limit=2)
            collected.extend(page["revisions"])
            after = page["next_after"]
            if not page["has_more"]:
                break
            # 翻页途中再插入一条新写入
            self.server.post(
                "/documents/product-doc/revisions",
                {"base_seq": after, "author": "路人",
                 "edits": [{"position": 0, "delete": 0, "replace": "·"}]},
            )

        # 追平后再 drain 一次拿干净的最终视图
        _, final_after, reset, text = drain_all(
            self.server, "product-doc", page_size=2, start_after=0
        )
        self.assertFalse(reset)

        # 3) 缩短保留期，让客户端早先的位置过期
        self.server.post("/documents/product-doc/retention", {"retain": 3})
        stale_after = collected[0]["seq"]  # 很靠前的位置，必然已过期

        # 4) 服务重启，数据和保留期都持久化
        self.server = self.server.restart()

        status, reset_page = self.server.read_revisions(
            "product-doc", after=stale_after, limit=2
        )
        self.assertTrue(reset_page["reset"])
        self.assertEqual(reset_page["new_after"], reset_page["oldest_seq"])

        # 5) 用新位置继续读完全量，与当前文档逐字一致
        seen, after2, got_reset, final_text = drain_all(
            self.server, "product-doc", page_size=2, start_after=stale_after
        )
        self.assertTrue(got_reset)
        status, current = self.server.get("/documents/product-doc")
        self.assertEqual(after2, current["current_seq"])
        self.assertEqual(final_text, current["content"])

        # 两个客户端的并发写入都保留在最终文档里
        self.assertIn("【客户端A】", current["content"])
        self.assertIn("【客户端B】", current["content"])

    def test_read_all_from_scratch_always_equals_current(self):
        # 随机感的多轮写入后，任何时刻读全量都必须等于当前文档
        status, doc = self.server.get("/documents/product-doc")
        base = doc["current_seq"]
        for i in range(7):
            status, rev = self.server.post(
                "/documents/product-doc/revisions",
                {"base_seq": base + i, "author": f"j{i}",
                 "edits": [{"position": 0, "delete": 0, "replace": f"#{i}"}]},
            )
            self.assertEqual(status, 201)
            # 每写一条就读一次全量，逐字核对
            _, _, _, text = drain_all(self.server, "product-doc", page_size=3)
            status, current = self.server.get("/documents/product-doc")
            self.assertEqual(text, current["content"])
            self.assertEqual(rev["content"], current["content"])


if __name__ == "__main__":
    unittest.main()
