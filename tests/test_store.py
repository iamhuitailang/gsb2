import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.apportion import ShortfallError
from app.store import ConflictError, Store


def three_groups():
    return [
        {"id": "jia", "name": "甲", "share": 1},
        {"id": "yi", "name": "乙", "share": 1},
        {"id": "bing", "name": "丙", "share": 1},
    ]


def flat_amounts(state):
    return [n["amount"] for n in state["plan"]]


class StoreTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = os.path.join(self.tmp.name, "test.db")
        self.store = Store(self.db)

    def tearDown(self):
        self.store.close()
        self.tmp.cleanup()

    def test_requirement_5_full_lifecycle(self):
        # 1) 10 张, 甲乙丙 1:1:1 甲优先 -> 4,3,3
        state = self.store.create_batch(10, three_groups())
        self.assertEqual(state["version"], 1)
        self.assertEqual(flat_amounts(state), [4, 3, 3])
        bid = state["batch_id"]

        # 2) 甲确认 4 张
        confirmed, replayed = self.store.confirm(bid, "jia", 1, "key-confirm-jia")
        self.assertFalse(replayed)
        self.assertEqual(confirmed["version"], 2)
        self.assertTrue(confirmed["plan"][0]["confirmed"])
        self.assertEqual(confirmed["plan"][0]["amount"], 4)

        # 3) 总数改到 8: 甲保留 4, 乙丙各 2
        rec, _ = self.store.recompute(bid, 8, 2, "key-recompute-8")
        self.assertEqual(rec["version"], 3)
        self.assertEqual(flat_amounts(rec), [4, 2, 2])
        self.assertTrue(rec["plan"][0]["confirmed"])   # 老分法留得住

        # 4) 总数改到 3 应被挡住(缺口), 原方案保留
        with self.assertRaises(ShortfallError) as ctx:
            self.store.recompute(bid, 3, 3, "key-recompute-3")
        self.assertEqual(ctx.exception.gap, 1)
        unchanged = self.store.get_batch(bid)
        self.assertEqual(unchanged["total"], 8)        # 总量未变
        self.assertEqual(flat_amounts(unchanged), [4, 2, 2])
        self.assertEqual(unchanged["version"], 3)      # 版本未推进

    def test_confirm_idempotent_retry_does_not_duplicate(self):
        state = self.store.create_batch(10, three_groups())
        bid = state["batch_id"]
        first, r1 = self.store.confirm(bid, "jia", 1, "idem-1")
        second, r2 = self.store.confirm(bid, "jia", 1, "idem-1")  # 同键重试
        self.assertFalse(r1)
        self.assertTrue(r2)
        self.assertEqual(first["plan"], second["plan"])
        # 确认记录只有一条, 没有重复扣款
        confs = self.store.list_confirmations(bid)
        self.assertEqual(len(confs), 1)
        self.assertEqual(confs[0]["amount"], 4)

    def test_recompute_idempotent_retry(self):
        state = self.store.create_batch(10, three_groups())
        bid = state["batch_id"]
        a, _ = self.store.recompute(bid, 9, 1, "rec-1")
        b, replayed = self.store.recompute(bid, 9, 1, "rec-1")
        self.assertTrue(replayed)
        self.assertEqual(a["version"], b["version"])
        rounds = self.store.list_rounds(bid)
        self.assertEqual([r["action"] for r in rounds].count("recompute"), 1)

    def test_version_conflict_blocks_stale_operation(self):
        state = self.store.create_batch(10, three_groups())
        bid = state["batch_id"]
        self.store.confirm(bid, "jia", 1, "k1")        # 版本推进到 2
        # 仍基于 v1 的过期重算必须被挡下
        with self.assertRaises(ConflictError) as ctx:
            self.store.recompute(bid, 8, 1, "k2")
        self.assertEqual(ctx.exception.reason, "version_conflict")

    def test_duplicate_confirm_without_idempotency_conflicts(self):
        state = self.store.create_batch(10, three_groups())
        bid = state["batch_id"]
        self.store.confirm(bid, "jia", 1, None)
        with self.assertRaises(ConflictError) as ctx:
            self.store.confirm(bid, "jia", 2, None)
        self.assertEqual(ctx.exception.reason, "already_confirmed")

    def test_restart_persistence_and_audit_rounds(self):
        state = self.store.create_batch(10, three_groups())
        bid = state["batch_id"]
        self.store.confirm(bid, "jia", 1, "k")
        self.store.recompute(bid, 8, 2, "r8")
        try:
            self.store.recompute(bid, 3, 3, "r3")
        except ShortfallError:
            pass

        # 模拟重启: 用同一数据库文件新建 Store
        self.store.close()
        reopened = Store(self.db)
        self.addCleanup(reopened.close)

        loaded = reopened.get_batch(bid)
        self.assertEqual(loaded["total"], 8)
        self.assertEqual(flat_amounts(loaded), [4, 2, 2])

        # 每次确认采用的数字都可按批次查询
        confs = reopened.list_confirmations(bid)
        self.assertEqual(confs[0]["node_path"], "jia")
        self.assertEqual(confs[0]["amount"], 4)

        rounds = reopened.list_rounds(bid)
        actions = [r["action"] for r in rounds]
        self.assertEqual(actions,
                         ["create", "confirm", "recompute", "recompute_rejected"])
        rejected = rounds[-1]
        self.assertEqual(rejected["detail"]["gap"], 1)
        self.assertEqual(rejected["detail"]["requested_total"], 3)
        # 被拒轮次留痕的仍是原方案
        self.assertEqual([n["amount"] for n in rejected["plan"]], [4, 2, 2])

    def test_nested_confirm_freezes_subtree(self):
        groups = [{
            "id": "a", "name": "甲组", "share": 1,
            "children": [
                {"id": "a1", "share": 1},
                {"id": "a2", "share": 1},
            ],
        }, {"id": "b", "share": 1}]
        state = self.store.create_batch(10, groups)
        bid = state["batch_id"]
        # a 分到 5, 子级 a1/a2 按 1:1 分: 整份各 2, 补份给靠前的 a1 -> 3,2
        self.assertEqual([n["amount"] for n in state["plan"][0]["children"]], [3, 2])

        self.store.confirm(bid, "a", 1, "lock-a")
        rec, _ = self.store.recompute(bid, 6, 2, "shrink")
        a, b = rec["plan"]
        self.assertTrue(a["confirmed"])
        self.assertEqual(a["amount"], 5)                       # 父级锁定
        self.assertEqual([c["amount"] for c in a["children"]], [3, 2])  # 子树冻结
        self.assertEqual(b["amount"], 1)

    def test_ancestor_descendant_confirm_mutex(self):
        groups = [{
            "id": "a", "share": 1,
            "children": [{"id": "a1", "share": 1}],
        }]
        state = self.store.create_batch(4, groups)
        bid = state["batch_id"]
        self.store.confirm(bid, "a", 1, None)
        with self.assertRaises(ConflictError) as ctx:
            self.store.confirm(bid, "a/a1", 2, None)
        self.assertEqual(ctx.exception.reason, "ancestor_confirmed")


if __name__ == "__main__":
    unittest.main()
