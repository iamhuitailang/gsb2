"""要求 4：缩短历史保留期后，过期读位置返回可替换的完整版本和新位置；
客户端用新位置继续读不会重复得到已包含在快照里的更新。"""

import tempfile
import unittest

from tests.support import ServerProcess, drain_all


class RetentionTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.server = ServerProcess(self._tmp.name).start()

    def tearDown(self):
        self.server.stop()
        self._tmp.cleanup()

    def test_shorten_retention_compacts_old_revisions(self):
        # 内置文档当前到 seq=6，把保留期从 100 缩到 2
        status, doc = self.server.post("/documents/product-doc/retention", {"retain": 2})
        self.assertEqual(status, 200)
        self.assertEqual(doc["retain"], 2)
        # 只保留最新 2 条：seq=5、6，seq=0 基线不占保留名额
        self.assertEqual(doc["oldest_seq"], 5)
        self.assertEqual(doc["current_seq"], 6)

        # 被压缩的旧位置直接读不到了；after=4 恰好是最早保留位置的前一个，
        # 一条都没漏，正常续读即可
        status, page = self.server.read_revisions("product-doc", after=4, limit=10)
        self.assertEqual(status, 200)
        self.assertFalse(page["reset"])
        self.assertEqual([r["seq"] for r in page["revisions"]], [5, 6])

        # after=3 落在被压缩窗口之内（错过过 seq=4），才触发快照重置
        status, expired = self.server.read_revisions("product-doc", after=3, limit=10)
        self.assertTrue(expired["reset"])
        self.assertEqual(expired["new_after"], 5)

    def test_expired_position_returns_snapshot_and_new_position(self):
        # 客户端停在 after=2，期间保留期缩短，seq 1..4 被压缩
        self.server.post("/documents/product-doc/retention", {"retain": 2})

        status, reset = self.server.read_revisions("product-doc", after=2, limit=10)
        self.assertEqual(status, 200)
        self.assertTrue(reset["reset"])
        self.assertEqual(reset["reason"], "read_position_expired")

        # 新位置就是最早保留修订的 seq
        self.assertEqual(reset["new_after"], 5)
        # 快照是一份完整版本（全文），与 seq=5 修订后的内容一致
        status, page5 = self.server.read_revisions("product-doc", after=4, limit=1)
        self.assertEqual(reset["snapshot"], page5["revisions"][0]["content"])

    def test_continue_after_reset_does_not_repeat_snapshot_updates(self):
        self.server.post("/documents/product-doc/retention", {"retain": 2})
        status, reset = self.server.read_revisions("product-doc", after=2, limit=10)
        new_after = reset["new_after"]
        self.assertEqual(new_after, 5)

        # 放宽保留期，保证下面的新写入不会把快照位置再次挤出窗口，
        # 这样能纯粹验证「快照已包含的更新不重复」这一条
        self.server.post("/documents/product-doc/retention", {"retain": 100})

        # 重置之后又有新写入 seq=7、8
        status, doc = self.server.get("/documents/product-doc")
        for i in range(2):
            status, rev = self.server.post(
                "/documents/product-doc/revisions",
                {"base_seq": doc["current_seq"] + i, "author": "gina",
                 "edits": [{"position": 0, "delete": 0, "replace": f"新增{i}\n"}]},
            )
            self.assertEqual(status, 201)

        # 用新位置续读：只能拿到 seq > new_after 的修订，快照里已包含的 1..5 不会重复
        status, page = self.server.read_revisions("product-doc", after=new_after, limit=10)
        seqs = [r["seq"] for r in page["revisions"]]
        self.assertEqual(seqs, [6, 7, 8])
        self.assertTrue(all(s > new_after for s in seqs))

        # 端到端：从过期位置开始 drain，快照 + 后续修订拼出的全文与当前文档一致
        seen, after, got_reset, text = drain_all(
            self.server, "product-doc", page_size=1, start_after=2
        )
        self.assertTrue(got_reset)
        status, current = self.server.get("/documents/product-doc")
        self.assertEqual(after, current["current_seq"])
        self.assertEqual(text, current["content"])
        # 重置之后收到的修订不包含快照已涵盖的任何 seq
        self.assertTrue(all(r["seq"] > new_after for r in seen))

    def test_repeated_expired_read_is_stable(self):
        self.server.post("/documents/product-doc/retention", {"retain": 1})
        first = self.server.read_revisions("product-doc", after=1, limit=10)[1]
        second = self.server.read_revisions("product-doc", after=1, limit=10)[1]
        self.assertTrue(first["reset"] and second["reset"])
        self.assertEqual(first["new_after"], second["new_after"])
        self.assertEqual(first["snapshot"], second["snapshot"])

    def test_retention_keeps_at_least_one_revision(self):
        status, err = self.server.post(
            "/documents/product-doc/retention", {"retain": 0}
        )
        self.assertEqual(status, 400)

    def test_new_writes_after_compaction_still_paginate(self):
        # 压缩到只剩 seq=6，再连续写 5 条，保留期保持 1：窗口随写入持续滚动，
        # 每次新写入都会把上一条挤出窗口，客户端最终仍能靠快照读到一致全文
        self.server.post("/documents/product-doc/retention", {"retain": 1})
        status, doc = self.server.get("/documents/product-doc")
        base = doc["current_seq"]
        for i in range(5):
            status, _ = self.server.post(
                "/documents/product-doc/revisions",
                {"base_seq": base + i, "author": "hank",
                 "edits": [{"position": 0, "delete": 0, "replace": f"行{i} "}]},
            )
            self.assertEqual(status, 201)

        status, current = self.server.get("/documents/product-doc")
        self.assertEqual(current["oldest_seq"], current["current_seq"])  # 窗口里只剩最新一条

        # 旧位置过期 -> 快照 -> 续读；可能经历多次重置，最终全文必须与当前文档一致
        seen, after, got_reset, text = drain_all(
            self.server, "product-doc", page_size=2, start_after=3
        )
        self.assertTrue(got_reset)
        self.assertEqual(after, current["current_seq"])
        self.assertEqual(text, current["content"])
        # 快照之后收到的都是窗口内的新修订，且不早于快照位置
        self.assertTrue(all(r["seq"] >= current["oldest_seq"] for r in seen))


if __name__ == "__main__":
    unittest.main()
