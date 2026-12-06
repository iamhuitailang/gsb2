"""要求 2：按上次位置续读、按提交次序分页；同位置重试看到相同变动，不漏边界记录。"""

import tempfile
import threading
import unittest

from tests.support import ServerProcess, drain_all


class PaginationTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.server = ServerProcess(self._tmp.name).start()

    def tearDown(self):
        self.server.stop()
        self._tmp.cleanup()

    def test_pages_follow_commit_order_without_gaps_or_duplicates(self):
        status, first = self.server.read_revisions("product-doc", after=0, limit=3)
        self.assertEqual([r["seq"] for r in first["revisions"]], [1, 2, 3])
        self.assertTrue(first["has_more"])
        self.assertEqual(first["next_after"], 3)

        status, second = self.server.read_revisions("product-doc", after=3, limit=3)
        self.assertEqual([r["seq"] for r in second["revisions"]], [4, 5, 6])
        self.assertFalse(second["has_more"])

        # 已经追平时再读：空变动，位置不变
        status, idle = self.server.read_revisions("product-doc", after=6, limit=3)
        self.assertEqual(idle["revisions"], [])
        self.assertEqual(idle["next_after"], 6)
        self.assertFalse(idle["has_more"])

    def test_same_position_retry_is_idempotent(self):
        # 客户端拿同一个位置重试，必须看到完全相同的变动（不漏、不重）
        status, a = self.server.read_revisions("product-doc", after=2, limit=2)
        status, b = self.server.read_revisions("product-doc", after=2, limit=2)
        self.assertEqual(status, 200)
        self.assertEqual(
            [(r["seq"], r["content"]) for r in a["revisions"]],
            [(r["seq"], r["content"]) for r in b["revisions"]],
        )
        self.assertEqual([r["seq"] for r in a["revisions"]], [3, 4])

        # 再重试十次，边界记录 seq=3 始终稳定出现
        for _ in range(10):
            status, again = self.server.read_revisions("product-doc", after=2, limit=2)
            self.assertEqual([r["seq"] for r in again["revisions"]], [3, 4])

    def test_boundary_record_is_not_skipped(self):
        # after=N 是排他的：seq=N 不返回，seq=N+1 一定返回
        for after in range(0, 7):
            status, page = self.server.read_revisions("product-doc", after=after, limit=100)
            seqs = [r["seq"] for r in page["revisions"]]
            self.assertEqual(seqs, [s for s in range(1, 7) if s > after])

    def test_new_writes_arrive_mid_pagination(self):
        """分页途中有新写入：先读到旧的一页，新提交的修订在下一页出现，不丢不乱。"""
        status, page1 = self.server.read_revisions("product-doc", after=0, limit=3)
        self.assertEqual([r["seq"] for r in page1["revisions"]], [1, 2, 3])

        # 客户端翻页期间，另一个人提交了修订
        status, new_rev = self.server.post(
            "/documents/product-doc/revisions",
            {"base_seq": 6, "author": "frank",
             "edits": [{"position": 0, "delete": 0, "replace": "临时补充\n"}]},
        )
        self.assertEqual(new_rev["seq"], 7)

        status, page2 = self.server.read_revisions(
            "product-doc", after=page1["next_after"], limit=3
        )
        self.assertEqual([r["seq"] for r in page2["revisions"]], [4, 5, 6])
        self.assertTrue(page2["has_more"])

        status, page3 = self.server.read_revisions(
            "product-doc", after=page2["next_after"], limit=3
        )
        self.assertEqual([r["seq"] for r in page3["revisions"]], [7])

        seen, after, reset, text = drain_all(self.server, "product-doc", page_size=2)
        status, current = self.server.get("/documents/product-doc")
        self.assertEqual(after, 7)
        self.assertEqual(text, current["content"])

    def test_concurrent_submissions_all_survive(self):
        """并发修订：多个线程同时基于同一版本写不同位置，全部落库且顺序位置唯一。"""
        status, doc = self.server.get("/documents/product-doc")
        base = doc["current_seq"]
        content_len = len(doc["content"])

        errors = []
        results = []

        def worker(idx):
            # 每个线程在不同位置插入各自的标记：idx 大的更靠近文末，
            # 互不重叠（rebase 会自动平移坐标）
            position = max(0, content_len - idx)
            status, body = self.server.post(
                "/documents/product-doc/revisions",
                {"base_seq": base, "author": f"worker-{idx}",
                 "edits": [{"position": position, "delete": 0,
                            "replace": f"[w{idx}]"}]},
            )
            if status != 201:
                errors.append((idx, status, body))
            else:
                results.append(body)

        threads = [threading.Thread(target=worker, args=(i,)) for i in range(8)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()

        self.assertEqual(errors, [])
        seqs = sorted(r["seq"] for r in results)
        self.assertEqual(len(seqs), 8)
        self.assertEqual(len(set(seqs)), 8)  # 位置全局唯一递增
        self.assertEqual(seqs, list(range(base + 1, base + 9)))

        # 每个成功响应都记录了它基于的版本（都是 base，由服务端 rebase）
        self.assertTrue(all(r["base_seq"] == base for r in results))

        # 读全量后与当前文档一致，且 8 个标记都在
        _, after, reset, text = drain_all(self.server, "product-doc", page_size=3)
        status, current = self.server.get("/documents/product-doc")
        self.assertEqual(after, current["current_seq"])
        self.assertEqual(text, current["content"])
        for idx in range(8):
            self.assertIn(f"[w{idx}]", text)


if __name__ == "__main__":
    unittest.main()
