"""引擎纯逻辑测试: 双时间轴解析、折叠边界、冲突区间、精度。"""

import unittest
from datetime import date
from decimal import Decimal

from ruler_api import engine


def seg(sid, seq, f, t, coef, known):
    return {
        "id": sid,
        "seq": seq,
        "valid_from": date.fromisoformat(f),
        "valid_to": date.fromisoformat(t),
        "coefficient": Decimal(coef),
        "known_on": date.fromisoformat(known),
        "batch_id": None,
        "version_at_apply": seq,
    }


BASE = seg("sg-base", 1, "2026-01-01", "2026-01-10", "2", "2026-01-01")
CORR = seg("sg-corr", 2, "2026-01-04", "2026-01-06", "3", "2026-01-08")


class ResolutionTests(unittest.TestCase):
    def test_as_of_knowledge_filters_later_correction(self):
        # 第7日知悉: 更正(第8日录入)不可见 -> 系数2
        w7 = engine.resolve_winner([BASE, CORR], date(2026, 1, 5), date(2026, 1, 7))
        self.assertEqual(w7["id"], "sg-base")
        self.assertEqual(w7["coefficient"], Decimal("2"))
        # 第8日知悉: 更正可见且追加顺序靠后 -> 系数3
        w8 = engine.resolve_winner([BASE, CORR], date(2026, 1, 5), date(2026, 1, 8))
        self.assertEqual(w8["id"], "sg-corr")
        self.assertEqual(w8["coefficient"], Decimal("3"))

    def test_sides_keep_original_coefficient(self):
        for day, expect in [("2026-01-03", "2"), ("2026-01-07", "2"), ("2026-01-10", "2")]:
            w = engine.resolve_winner([BASE, CORR], date.fromisoformat(day), date(2026, 1, 8))
            self.assertEqual(w["coefficient"], Decimal(expect), day)

    def test_no_coverage_is_uncalibrated(self):
        result = engine.interpret(Decimal("10"), date(2026, 1, 12), [BASE])
        self.assertEqual(result["status"], "uncalibrated")
        self.assertIsNone(result["coefficient"])
        self.assertEqual(result["value"], Decimal("10"))

    def test_decimal_exact_multiplication(self):
        result = engine.interpret(Decimal("0.1"), date(2026, 1, 5), [BASE, CORR])
        self.assertEqual(result["value"], Decimal("0.3"))

    def test_worked_example_numbers(self):
        raw = Decimal("10")
        at_day7 = engine.interpret(raw, date(2026, 1, 5), [BASE, CORR], date(2026, 1, 7))
        at_day8 = engine.interpret(raw, date(2026, 1, 5), [BASE, CORR], date(2026, 1, 8))
        self.assertEqual(at_day7["value"], Decimal("20"))
        self.assertEqual(at_day8["value"], Decimal("30"))


class PartitionTests(unittest.TestCase):
    def test_effective_intervals_split_into_three(self):
        intervals = engine.effective_intervals([BASE, CORR])
        triples = [
            (iv["valid_from"].isoformat(), iv["valid_to"].isoformat(), str(iv["coefficient"]))
            for iv in intervals
        ]
        self.assertEqual(
            triples,
            [
                ("2026-01-01", "2026-01-03", "2"),
                ("2026-01-04", "2026-01-06", "3"),
                ("2026-01-07", "2026-01-10", "2"),
            ],
        )

    def test_as_of_partition_before_correction(self):
        intervals = engine.effective_intervals([BASE, CORR], date(2026, 1, 7))
        self.assertEqual(len(intervals), 1)
        self.assertEqual(intervals[0]["valid_from"], date(2026, 1, 1))
        self.assertEqual(intervals[0]["valid_to"], date(2026, 1, 10))
        self.assertEqual(intervals[0]["coefficient"], Decimal("2"))


class ConflictTests(unittest.TestCase):
    def test_intersection_range(self):
        item_b = engine.ScaleItem(
            date(2026, 1, 5), date(2026, 1, 7), Decimal("5"), date(2026, 1, 9)
        )
        ranges = engine.find_conflicts([item_b], [CORR])
        self.assertEqual(len(ranges), 1)
        self.assertEqual(ranges[0]["valid_from"], date(2026, 1, 5))
        self.assertEqual(ranges[0]["valid_to"], date(2026, 1, 6))
        self.assertEqual(ranges[0]["days"], 2)
        self.assertEqual(ranges[0]["details"][0]["against_batch_id"], None)  # CORR 无 batch

    def test_disjoint_items_no_conflict(self):
        item = engine.ScaleItem(
            date(2026, 1, 12), date(2026, 1, 14), Decimal("4"), date(2026, 1, 12)
        )
        self.assertEqual(engine.find_conflicts([item], [CORR]), [])


class PreviewTests(unittest.TestCase):
    def test_preview_affected_readings_and_boundaries(self):
        readings = [
            {"id": "rd-1", "raw_value": Decimal("10"), "measured_on": date(2026, 1, 5),
             "recorded_on": date(2026, 1, 5)},
            {"id": "rd-2", "raw_value": Decimal("5"), "measured_on": date(2026, 1, 12),
             "recorded_on": date(2026, 1, 12)},
        ]
        items = [engine.ScaleItem(
            date(2026, 1, 4), date(2026, 1, 6), Decimal("3"), date(2026, 1, 8)
        )]
        pv = engine.build_preview([BASE], readings, items, base_version=1, current_version=1)
        self.assertEqual(pv["affected_count"], 1)
        a = pv["affected_readings"][0]
        self.assertEqual(a["reading_id"], "rd-1")
        self.assertEqual(a["before"]["value"], Decimal("20"))
        self.assertEqual(a["after"]["value"], Decimal("30"))
        self.assertTrue(a["changed"])
        dates = {b["date"] for b in pv["boundaries"]}
        self.assertIn("2026-01-04", dates)
        self.assertIn("2026-01-07", dates)
        self.assertFalse(pv["stale_base"])

    def test_preview_detects_drift_against_newer_version(self):
        newer = seg("sg-a", 2, "2026-01-04", "2026-01-06", "3", "2026-01-08")
        newer["version_at_apply"] = 2
        readings = []
        items = [engine.ScaleItem(
            date(2026, 1, 5), date(2026, 1, 7), Decimal("5"), date(2026, 1, 9)
        )]
        pv = engine.build_preview([BASE, newer], readings, items, base_version=1, current_version=2)
        self.assertTrue(pv["stale_base"])
        self.assertEqual(pv["drift_conflicts"][0]["valid_from"], "2026-01-05")
        self.assertEqual(pv["drift_conflicts"][0]["valid_to"], "2026-01-06")


if __name__ == "__main__":
    unittest.main()
