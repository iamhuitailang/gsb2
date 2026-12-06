"""补充：多个文档各自维护独立的顺序位置，保留期也互不影响。"""

import tempfile
import unittest

from tests.support import ServerProcess, drain_all


class MultiDocumentTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.server = ServerProcess(self._tmp.name, seed=False).start()

    def tearDown(self):
        self.server.stop()
        self._tmp.cleanup()

    def test_each_document_has_independent_positions(self):
        for doc in ("doc-a", "doc-b"):
            status, _ = self.server.post(
                "/documents", {"doc_id": doc, "content": "初始", "retain": 100}
            )
            self.assertEqual(status, 201)

        # 交错提交，两个文档的 seq 都应各自从 1 开始递增
        for i in range(3):
            status, ra = self.server.post(
                "/documents/doc-a/revisions",
                {"base_seq": i, "author": "a",
                 "edits": [{"position": 0, "delete": 0, "replace": "A"}]},
            )
            self.assertEqual(status, 201)
            self.assertEqual(ra["seq"], i + 1)

            status, rb = self.server.post(
                "/documents/doc-b/revisions",
                {"base_seq": i, "author": "b",
                 "edits": [{"position": 0, "delete": 0, "replace": "B"}]},
            )
            self.assertEqual(status, 201)
            self.assertEqual(rb["seq"], i + 1)

        # 文档 A 缩短保留期，不影响文档 B 的历史
        status, da = self.server.post("/documents/doc-a/retention", {"retain": 1})
        self.assertEqual(da["oldest_seq"], 3)
        status, db = self.server.get("/documents/doc-b")
        self.assertEqual(db["oldest_seq"], 1)
        self.assertEqual(db["current_seq"], 3)

        # 文档 B 仍能从头读全量并与当前版本一致
        _, after, reset, text = drain_all(self.server, "doc-b", page_size=2)
        self.assertFalse(reset)
        self.assertEqual(after, 3)
        self.assertEqual(text, db["content"])

        # 文档 A 的旧位置过期，返回的快照只属于 A
        status, reset_page = self.server.read_revisions("doc-a", after=1, limit=5)
        self.assertTrue(reset_page["reset"])
        self.assertIn("A", reset_page["snapshot"])
        self.assertNotIn("B", reset_page["snapshot"])

    def test_create_duplicate_document_is_rejected(self):
        self.server.post("/documents", {"doc_id": "dup"})
        status, err = self.server.post("/documents", {"doc_id": "dup"})
        self.assertEqual(status, 400)
        self.assertIn("已存在", err["message"])


if __name__ == "__main__":
    unittest.main()
