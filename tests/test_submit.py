"""要求 1：同一文档顺序提交修改并取得顺序位置，每次修改与基于的版本一起记录。"""

import tempfile
import unittest

from tests.support import ServerProcess, drain_all


class SubmitTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.server = ServerProcess(self._tmp.name).start()

    def tearDown(self):
        self.server.stop()
        self._tmp.cleanup()

    def test_seed_revisions_are_present(self):
        status, doc = self.server.get("/documents/product-doc")
        self.assertEqual(status, 200)
        # seq=0 是建文档基线，内置 6 条修订占 seq 1..6
        self.assertEqual(doc["current_seq"], 6)
        self.assertEqual(doc["oldest_seq"], 1)

        status, page = self.server.read_revisions("product-doc", after=0, limit=100)
        self.assertEqual(status, 200)
        seqs = [r["seq"] for r in page["revisions"]]
        self.assertEqual(seqs, [1, 2, 3, 4, 5, 6])
        # 每条修订都带着它基于的版本
        self.assertEqual(
            [r["base_seq"] for r in page["revisions"]],
            [0, 1, 2, 3, 4, 5],
        )
        self.assertEqual(
            [r["author"] for r in page["revisions"]],
            ["alice", "alice", "bob", "alice", "bob", "carol"],
        )

    def test_submit_returns_monotonic_position_and_records_base(self):
        status, doc = self.server.get("/documents/product-doc")
        base = doc["current_seq"]

        status, rev1 = self.server.post(
            "/documents/product-doc/revisions",
            {"base_seq": base, "author": "dave",
             "edits": [{"position": 0, "delete": 0, "replace": "【重点】"}]},
        )
        self.assertEqual(status, 201)
        self.assertEqual(rev1["seq"], base + 1)
        self.assertEqual(rev1["base_seq"], base)
        self.assertTrue(rev1["content"].startswith("【重点】"))

        status, rev2 = self.server.post(
            "/documents/product-doc/revisions",
            {"base_seq": rev1["seq"], "author": "dave",
             "edits": [{"position": len(rev1["content"]), "delete": 0, "replace": "（完）"}]},
        )
        self.assertEqual(status, 201)
        self.assertEqual(rev2["seq"], base + 2)
        self.assertEqual(rev2["base_seq"], rev1["seq"])
        self.assertTrue(rev2["content"].endswith("（完）"))

    def test_edit_out_of_range_is_rejected(self):
        status, err = self.server.post(
            "/documents/product-doc/revisions",
            {"base_seq": 6, "author": "dave",
             "edits": [{"position": 99999, "delete": 5, "replace": "x"}]},
        )
        self.assertEqual(status, 400)
        self.assertIn("越界", err["message"])

    def test_full_read_matches_current_document(self):
        # 再写两条，然后从头读全量，拼出来必须与当前文档完全一致
        status, doc = self.server.get("/documents/product-doc")
        base = doc["current_seq"]
        for i in range(2):
            status, rev = self.server.post(
                "/documents/product-doc/revisions",
                {"base_seq": base + i, "author": "erin",
                 "edits": [{"position": 0, "delete": 0, "replace": f"第{i}条 "}]},
            )
            self.assertEqual(status, 201)

        seen, after, reset, text = drain_all(self.server, "product-doc", page_size=2)
        self.assertFalse(reset)
        status, current = self.server.get("/documents/product-doc")
        self.assertEqual(after, current["current_seq"])
        self.assertEqual(text, current["content"])
        # seq=0 基线内容为空串，读接口从 seq=1 开始返回
        self.assertEqual([r["seq"] for r in seen], list(range(1, current["current_seq"] + 1)))


if __name__ == "__main__":
    unittest.main()
