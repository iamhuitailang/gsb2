"""要求 3：两个客户端从旧版继续写 —— 引用版本缺失或同处冲突时，
明确指出当前版本和需要合并的内容。"""

import tempfile
import unittest

from tests.support import ServerProcess


class ConflictTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        # 不要内置数据，自己构造可控场景
        self.server = ServerProcess(self._tmp.name, seed=False).start()
        _, doc = self.server.post(
            "/documents", {"doc_id": "notes", "content": "零一二三四五六七八九", "retain": 100}
        )
        self.assertEqual(doc["current_seq"], 0)

    def tearDown(self):
        self.server.stop()
        self._tmp.cleanup()

    def _submit(self, base_seq, position, delete=0, replace="", author="c"):
        return self.server.post(
            "/documents/notes/revisions",
            {"base_seq": base_seq, "author": author,
             "edits": [{"position": position, "delete": delete, "replace": replace}]},
        )

    def test_overlapping_edits_conflict_and_reports_merge_info(self):
        # 客户端 A、B 都基于 seq=0，想改同一个字「三」(位置 3)
        status, rev_a = self._submit(0, position=3, delete=1, replace="叁", author="A")
        self.assertEqual(status, 201)
        self.assertEqual(rev_a["seq"], 1)

        # B 仍然基于旧版 seq=0 提交，区间与 A 重叠 -> 409
        status, err = self._submit(0, position=3, delete=1, replace="3", author="B")
        self.assertEqual(status, 409)
        self.assertEqual(err["error"], "edit_conflict")

        # 明确指出当前版本
        self.assertEqual(err["current_seq"], 1)
        self.assertEqual(err["current_content"], rev_a["content"])
        # 明确指出客户端基于的旧版
        self.assertEqual(err["your_base_seq"], 0)
        self.assertEqual(err["your_base_content"], "零一二三四五六七八九")
        # 明确指出需要合并的那条修订及其内容
        conflict_rev = err["conflicting_revision"]
        self.assertEqual(conflict_rev["seq"], 1)
        self.assertEqual(conflict_rev["author"], "A")
        self.assertEqual(conflict_rev["content"], rev_a["content"])
        self.assertEqual(conflict_rev["edits"],
                         [{"position": 3, "delete": 1, "replace": "叁"}])

        # B 合并到当前版后（改到不重叠的位置）重试，成功
        status, rev_b = self._submit(1, position=0, delete=0, replace="【", author="B")
        self.assertEqual(status, 201)
        self.assertEqual(rev_b["base_seq"], 1)
        self.assertTrue(rev_b["content"].startswith("【"))

    def test_same_position_inserts_conflict(self):
        # 同一位置的两个纯插入也视为同处冲突（顺序无法自动判定）
        status, rev_a = self._submit(0, position=4, replace="甲", author="A")
        self.assertEqual(status, 201)
        status, err = self._submit(0, position=4, replace="乙", author="B")
        self.assertEqual(status, 409)
        self.assertEqual(err["conflicting_revision"]["seq"], rev_a["seq"])

    def test_non_overlapping_stale_edits_are_rebased(self):
        # 不重叠的旧版编辑应被自动平移坐标并接受
        status, rev_a = self._submit(0, position=2, delete=1, replace="两", author="A")
        self.assertEqual(status, 201)  # 「二」->「两」，长度不变
        # B 在文末追加（位置 10），与 A 不重叠
        status, rev_b = self._submit(0, position=10, replace="尾", author="B")
        self.assertEqual(status, 201)
        self.assertEqual(rev_b["base_seq"], 0)
        # A 的替换保留，B 的内容也在文末
        self.assertIn("两", rev_b["content"])
        self.assertTrue(rev_b["content"].endswith("尾"))

    def test_insert_before_is_rewritten_without_conflict(self):
        # A 在位置 5 插入两个字，B 基于旧版在更前面的位置插入 -> 坐标平移成功
        status, rev_a = self._submit(0, position=5, replace="插入", author="A")
        self.assertEqual(status, 201)
        status, rev_b = self._submit(0, position=1, replace="前", author="B")
        self.assertEqual(status, 201)
        self.assertEqual(rev_b["content"][1], "前")
        # A 的两个字仍然位于「五」之前（原位置 5 被 B 平移为 6）
        self.assertIn("插入五", rev_b["content"])

    def test_missing_base_version_reports_current_for_merge(self):
        # 先制造一些历史，再把保留期缩短到 1，旧版本被压缩
        self._submit(0, position=0, replace="a", author="A")   # seq 1
        self._submit(1, position=1, replace="b", author="A")   # seq 2
        self._submit(2, position=2, replace="c", author="A")   # seq 3

        status, doc = self.server.post(
            "/documents/notes/retention", {"retain": 1}
        )
        self.assertEqual(status, 200)
        self.assertEqual(doc["oldest_seq"], doc["current_seq"])  # 只剩最新一条

        # 客户端拿着早就过期的 base_seq=1 来写 -> 409 base_version_missing
        status, err = self._submit(1, position=0, replace="z", author="stale")
        self.assertEqual(status, 409)
        self.assertEqual(err["error"], "base_version_missing")
        self.assertEqual(err["your_base_seq"], 1)
        self.assertLessEqual(err["oldest_seq"], err["current_seq"])
        # 给出当前完整版本，客户端据此合并
        self.assertEqual(err["current_content"], doc["content"])

        # 合并后基于当前版本重试即可成功
        status, ok = self._submit(doc["current_seq"], position=0, replace="z", author="stale")
        self.assertEqual(status, 201)
        self.assertTrue(ok["content"].startswith("z"))

    def test_unknown_document_is_404(self):
        status, err = self.server.get("/documents/nope/revisions?after=0")
        self.assertEqual(status, 404)
        status, err = self.server.post(
            "/documents/nope/revisions",
            {"base_seq": 0, "author": "x", "edits": [{"position": 0, "replace": "y"}]},
        )
        self.assertEqual(status, 404)


if __name__ == "__main__":
    unittest.main()
