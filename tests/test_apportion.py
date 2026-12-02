import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.apportion import (
    ApportionError,
    ShortfallError,
    allocate_tree,
    hamilton,
    index_nodes,
)


def amounts(nodes):
    return [n["amount"] for n in nodes]


class TestHamilton(unittest.TestCase):
    def test_fixed_scenario_10_sheets_three_equal_groups(self):
        # 验收第 5 条: 10 张, 甲乙丙 1:1:1, 甲优先 -> 4,3,3
        parts = hamilton(10, [1, 1, 1])
        bases = [p[0] for p in parts]
        sups = [p[1] for p in parts]
        self.assertEqual(bases, [3, 3, 3])          # 整份各 3
        self.assertEqual(sups, [1, 0, 0])           # 唯一补份给甲(顺序优先)
        self.assertEqual([b + s for b, s, _ in parts], [4, 3, 3])

    def test_no_remainder_exact_division(self):
        parts = hamilton(9, [1, 1, 1])
        self.assertEqual([p[0] for p in parts], [3, 3, 3])
        self.assertEqual([p[1] for p in parts], [0, 0, 0])

    def test_tie_broken_by_input_order(self):
        # 3 张、两组等额: 余量相同, 排序靠前的组拿补份
        parts = hamilton(3, [1, 1])
        self.assertEqual([b + s for b, s, _ in parts], [2, 1])

    def test_larger_remainder_wins(self):
        # 10 张, 份额 1:2 -> 配额 3.33 / 6.67, 乙余量大先补 -> 3,7
        parts = hamilton(10, [1, 2])
        self.assertEqual([b + s for b, s, _ in parts], [3, 7])

    def test_zero_share_group_gets_nothing_but_defined_result(self):
        parts = hamilton(10, [1, 1, 0])
        self.assertEqual([b + s for b, s, _ in parts], [5, 5, 0])
        self.assertEqual(parts[2], (0, 0, 0))       # 空组/零份额明确为 0

    def test_total_zero(self):
        self.assertEqual(hamilton(0, [1, 2, 3]), [(0, 0, 0)] * 3)

    def test_all_zero_shares_with_positive_total_rejected(self):
        with self.assertRaises(ApportionError):
            hamilton(5, [0, 0])

    def test_empty_groups_positive_total_rejected(self):
        with self.assertRaises(ApportionError):
            hamilton(5, [])

    def test_sum_invariant(self):
        # 任意输入下分配合计恒等于总量, 且每张都是整张
        for total in range(0, 30):
            for shares in ([1, 1, 1], [1, 2, 3], [2, 0, 5], [7, 11]):
                parts = hamilton(total, shares)
                self.assertEqual(sum(b + s for b, s, _ in parts), total)
                for b, s, _ in parts:
                    self.assertGreaterEqual(b, 0)
                    self.assertIn(s, (0, 1))

    def test_invalid_inputs(self):
        with self.assertRaises(ApportionError):
            hamilton(-1, [1])
        with self.assertRaises(ApportionError):
            hamilton(1.5, [1])
        with self.assertRaises(ApportionError):
            hamilton(5, [1, -2])


class TestTreeAllocation(unittest.TestCase):
    def _three_groups(self):
        return [
            {"id": "jia", "name": "甲", "share": 1},
            {"id": "yi", "name": "乙", "share": 1},
            {"id": "bing", "name": "丙", "share": 1},
        ]

    def test_flat_allocation_traceable(self):
        nodes = allocate_tree(self._three_groups(), 10)
        self.assertEqual(amounts(nodes), [4, 3, 3])
        jia = nodes[0]
        self.assertEqual((jia["base"], jia["supplement"]), (3, 1))  # 可追整份/补份
        self.assertEqual(jia["amount"], jia["base"] + jia["supplement"])
        self.assertEqual(jia["path"], "jia")

    def test_nested_children_never_exceed_parent(self):
        groups = [{
            "id": "a", "share": 1,
            "children": [
                {"id": "a1", "share": 1},
                {"id": "a2", "share": 2},
            ],
        }, {"id": "b", "share": 1}]
        nodes = allocate_tree(groups, 10)
        a, b = nodes
        self.assertEqual(a["amount"] + b["amount"], 10)
        child_sum = sum(c["amount"] for c in a["children"])
        self.assertEqual(child_sum, a["amount"])               # 子级合计=父级, 不超发
        self.assertEqual([c["amount"] for c in a["children"]], [2, 3])

    def test_nested_zero_share_children_with_positive_amount_rejected(self):
        groups = [{
            "id": "a", "share": 1,
            "children": [{"id": "a1", "share": 0}, {"id": "a2", "share": 0}],
        }]
        with self.assertRaises(ApportionError):
            allocate_tree(groups, 4)

    def test_nested_children_zero_amount_defined_result(self):
        groups = [
            {"id": "a", "share": 0,
             "children": [{"id": "a1", "share": 1}, {"id": "a2", "share": 1}]},
            {"id": "b", "share": 1},
        ]
        nodes = allocate_tree(groups, 5)
        self.assertEqual(amounts(nodes), [0, 5])
        self.assertEqual(amounts(nodes[0]["children"]), [0, 0])  # 空组子级明确为 0

    def test_locked_recompute_to_8(self):
        # 甲确认 4 张后总数改到 8: 甲保留 4, 乙丙各 2
        nodes = allocate_tree(self._three_groups(), 8, locked={"jia": 4})
        self.assertEqual(amounts(nodes), [4, 2, 2])
        self.assertTrue(nodes[0]["locked"])
        self.assertFalse(nodes[1].get("locked"))

    def test_locked_shortfall_to_3_rejected(self):
        # 总数改到 3, 但甲已保留 4 -> 缺口 1
        with self.assertRaises(ShortfallError) as ctx:
            allocate_tree(self._three_groups(), 3, locked={"jia": 4})
        self.assertEqual(ctx.exception.gap, 1)
        self.assertEqual(ctx.exception.reserved, 4)
        self.assertEqual(ctx.exception.available, 3)

    def test_nested_shortfall_inside_child(self):
        groups = [{
            "id": "a", "share": 1,
            "children": [{"id": "a1", "share": 1}, {"id": "a2", "share": 1}],
        }]
        # 父级 a 分到 3, 但 a1 已锁定 4 -> 子层缺口
        with self.assertRaises(ShortfallError) as ctx:
            allocate_tree(groups, 3, locked={"a/a1": 4})
        self.assertEqual(ctx.exception.path, "a")

    def test_duplicate_id_rejected(self):
        with self.assertRaises(ApportionError):
            allocate_tree([{"id": "x", "share": 1}, {"id": "x", "share": 1}], 3)

    def test_index_nodes(self):
        groups = [{
            "id": "a", "share": 1,
            "children": [{"id": "a1", "share": 1}],
        }]
        idx = index_nodes(allocate_tree(groups, 2))
        self.assertIn("a", idx)
        self.assertIn("a/a1", idx)


if __name__ == "__main__":
    unittest.main()
