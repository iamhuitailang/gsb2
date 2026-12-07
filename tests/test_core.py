"""headless 单元测试: python3 -m unittest discover -s tests -v"""

import os
import tempfile
import unittest

import numpy as np
from PIL import Image

from cmyk_preview import core, sample, view


def make_plates(values):
    """values: (C, M, Y, K) -> 单个像素 (4,1,1) 的版图。"""
    return np.array(values, dtype=np.float64).reshape(4, 1, 1)


class CoreRulesTest(unittest.TestCase):
    def test_total_ink_and_composite(self):
        plates = make_plates((70, 70, 70, 70))
        self.assertAlmostEqual(core.total_ink(plates)[0, 0], 280.0)
        rgb = core.composite_rgb(plates)[0, 0]
        expected = round(255 * 0.3 * 0.3)
        self.assertEqual(tuple(int(v) for v in rgb), (expected,) * 3)

    def test_boundary_equal_limit_is_not_exceeding(self):
        plates = make_plates((75, 75, 75, 75))      # 恰好 300
        self.assertFalse(core.exceeding_mask(plates, 300.0)[0, 0])
        over = make_plates((76, 75, 75, 75))        # 301
        self.assertTrue(core.exceeding_mask(over, 300.0)[0, 0])
        # 浮点边界同样按严格大于处理
        edge = make_plates((100, 100, 100, 0))      # 恰好 300
        self.assertFalse(core.exceeding_mask(edge, 300.0)[0, 0])

    def test_blank_never_exceeds(self):
        blank = np.zeros((4, 5, 5))
        self.assertEqual(core.exceeding_mask(blank, 0.0).sum(), 0)
        self.assertTrue((core.composite_rgb(blank) == 255).all())


class ReductionTest(unittest.TestCase):
    def setUp(self):
        self.s = sample.build_sample()

    def test_dark370_proportional_lands_on_limit(self):
        report = core.analyze(self.s.plates, 300, core.METHOD_PROPORTIONAL,
                              protected_mask=np.zeros(self.s.plates.shape[1:], bool))
        x, y = self.s.anchors["大片深块370"]
        np.testing.assert_allclose(report.plates_out[:, y, x].sum(), 300.0, atol=1e-8)
        # 等比: 四层削减比例相同
        before = self.s.plates[:, y, x]
        after = report.plates_out[:, y, x]
        np.testing.assert_allclose(after / before, after[0] / before[0], rtol=1e-8)
        self.assertFalse(report.unresolved_mask.any())

    def test_ucr_keeps_more_black_than_proportional(self):
        x, y = self.s.anchors["大片深块370"]
        no_protect = np.zeros(self.s.plates.shape[1:], bool)
        prop = core.analyze(self.s.plates, 300, core.METHOD_PROPORTIONAL, no_protect)
        ucr = core.analyze(self.s.plates, 300, core.METHOD_UCR, no_protect)
        self.assertGreater(ucr.plates_out[3, y, x], prop.plates_out[3, y, x])
        # 彩色层削得更多
        self.assertLess(ucr.plates_out[0, y, x], prop.plates_out[0, y, x])
        np.testing.assert_allclose(ucr.plates_out[:, y, x].sum(), 300.0, atol=1e-8)

    def test_ucr_chroma_exhausted_then_black_cut(self):
        # 情形一: 彩色层足够承担削减时, K 完全不动
        plates = make_plates((50, 50, 50, 100))     # 250 -> 目标 200, 只需削 50
        over = np.ones((1, 1), bool)
        work = plates.copy()
        core._reduce_ucr(plates, 200, work, over)
        np.testing.assert_allclose(work[:, 0, 0],
                                   (100 / 3, 100 / 3, 100 / 3, 100), atol=1e-8)

        # 情形二: 彩色层削光仍不够, 剩余削减全部由 K 承担
        plates2 = make_plates((20, 20, 20, 100))    # 160 -> 目标 70, 需削 90
        work2 = plates2.copy()
        core._reduce_ucr(plates2, 70, work2, over)
        np.testing.assert_allclose(work2[:, 0, 0], (0, 0, 0, 70), atol=1e-8)

    def test_black_text_margin_protected(self):
        # 方式二下字形及留边被保护: 字形处的超额留在未解决列表里, 留边内一个像素都不动
        margin = core.dilate(self.s.text_mask, 2)
        r = core.analyze(self.s.plates, 300, core.METHOD_UCR, margin)
        glyph = self.s.text_mask
        self.assertTrue(r.unresolved_mask[glyph].all())
        # 被保护像素一个都没动
        self.assertFalse(r.changed_mask[margin].any())
        # 未解决连通域的实际像素都落在留边范围内, 且覆盖全部字形超额像素
        comps = core.label_components(r.unresolved_mask, r.total_after)
        self.assertTrue(comps)
        self.assertTrue((r.unresolved_mask <= margin).all())
        self.assertTrue(r.unresolved_mask[glyph].all())

    def test_manual_protected_rect_stays_unresolved(self):
        x, y = self.s.anchors["大片深块370"]
        mask = np.zeros(self.s.plates.shape[1:], bool)
        mask[60:90, 40:80] = True
        r = core.analyze(self.s.plates, 300, core.METHOD_PROPORTIONAL, mask)
        self.assertTrue(r.unresolved_mask[mask].any())
        self.assertFalse(r.changed_mask[mask].any())
        # 圈外的超额仍然被正常处理
        outside = r.exceed_mask & ~mask
        self.assertFalse(r.unresolved_mask[outside].any())

    def test_drop_warning_fires(self):
        # 上限压到 200: 370 深块单层削减量远超阈值 15
        r = core.analyze(self.s.plates, 200, core.METHOD_PROPORTIONAL,
                         np.zeros(self.s.plates.shape[1:], bool),
                         drop_threshold=15.0)
        x, y = self.s.anchors["大片深块370"]
        self.assertTrue(r.drop_warn_mask[y, x])
        self.assertTrue(r.drop_warn_channels[:, y, x].all())

    def test_no_method_leaves_values_untouched(self):
        r = core.analyze(self.s.plates, 300, core.METHOD_NONE,
                         np.zeros(self.s.plates.shape[1:], bool))
        np.testing.assert_array_equal(r.plates_out, self.s.plates)
        self.assertEqual(int(r.unresolved_mask.sum()), int(r.exceed_mask.sum()))


class IdempotenceTest(unittest.TestCase):
    def test_recompute_always_starts_from_original(self):
        s = sample.build_sample()
        mask = np.zeros(s.plates.shape[1:], bool)
        r1 = core.analyze(s.plates, 300, core.METHOD_PROPORTIONAL, mask)
        # 再用不同上限/策略重算, 结果必须等同于直接从原图算, 不依赖上一次输出
        r2 = core.analyze(s.plates, 260, core.METHOD_UCR, mask)
        r2_direct = core.analyze(s.plates, 260, core.METHOD_UCR, mask)
        r3 = core.analyze(s.plates, 300, core.METHOD_PROPORTIONAL, mask)
        np.testing.assert_array_equal(r1.plates_out, r3.plates_out)
        np.testing.assert_array_equal(r2.plates_out, r2_direct.plates_out)


class SampleFixtureTest(unittest.TestCase):
    def setUp(self):
        self.s = sample.build_sample()

    def test_fixed_regions(self):
        a = self.s.anchors
        # 四路各 70, 总量 280, 达标
        x, y = a["四路70总量280"]
        np.testing.assert_array_equal(self.s.plates[:, y, x], (70, 70, 70, 70))
        # 空白
        x, y = a["空白块"]
        np.testing.assert_array_equal(self.s.plates[:, y, x], 0)
        # 色域边缘: 单层 100, 其余为 0
        for name, idx in (("色域边缘_C", 0), ("色域边缘_M", 1),
                          ("色域边缘_Y", 2), ("色域边缘_K", 3)):
            x, y = a[name]
            self.assertEqual(self.s.plates[idx, y, x], 100)
            self.assertEqual(self.s.plates[:, y, x].sum(), 100)

    def test_dark_blocks_and_boundary(self):
        a = self.s.anchors
        x, y = a["大片深块370"]
        self.assertAlmostEqual(self.s.plates[:, y, x].sum(), 370)
        x, y = a["深块340"]
        self.assertAlmostEqual(self.s.plates[:, y, x].sum(), 340)
        # 边界块恰好 300
        for name in ("边界_恰好300_CMYK", "边界_恰好300_CMY"):
            x, y = a[name]
            self.assertAlmostEqual(self.s.plates[:, y, x].sum(), 300)
            self.assertFalse(core.exceeding_mask(
                self.s.plates[:, y:y + 1, x:x + 1], 300)[0, 0])

    def test_gradient_spans_below_and_above_limit(self):
        x0, y0, x1, y1 = self.s.regions["gradient"]
        total = self.s.plates[:, y0:y1, x0:x1].sum(axis=0)
        self.assertLess(total.min(), 300)
        self.assertGreater(total.max(), 300)
        # 梯度中存在恰好/极接近 300 的像素, 它们不被标超额
        exceed = total > 300 + core.EPS
        self.assertTrue(exceed.any())
        self.assertTrue((~exceed).any())

    def test_text_glyph_is_pure_black_and_exceeding(self):
        glyph = self.s.text_mask
        self.assertEqual(set(np.unique(self.s.plates[3][glyph])), {100.0})
        total = self.s.plates.sum(axis=0)
        self.assertGreater(total[glyph].min(), 300)


class ViewAndExportTest(unittest.TestCase):
    def setUp(self):
        self.s = sample.build_sample()
        self.mask = np.zeros(self.s.plates.shape[1:], bool)
        self.report = core.analyze(self.s.plates, 300,
                                   core.METHOD_PROPORTIONAL, self.mask)

    def test_all_view_and_overlay_modes_render(self):
        for mode in view.VIEW_MODES:
            rgb = view.render_base(self.report.plates_out, mode, 300)
            self.assertEqual(rgb.shape, (self.s.plates.shape[1],
                                         self.s.plates.shape[2], 3))
        for overlay in view.OVERLAY_MODES:
            rgb = view.render_report(self.report.plates_out, self.report,
                                     "composite", overlay,
                                     protected_rects=[(0, 0, 10, 10)],
                                     highlight_rect=(20, 20, 30, 30))
            self.assertEqual(rgb.dtype, np.uint8)

    def test_export_four_plates_and_csv(self):
        with tempfile.TemporaryDirectory() as tmp:
            paths = core.export_plates(self.report.plates_out, tmp, prefix="plate")
            self.assertEqual(len(paths), 4)
            for p, ch in zip(paths, core.CHANNELS):
                self.assertTrue(os.path.exists(p))
                with Image.open(p) as im:
                    self.assertEqual(im.mode, "L")
                    arr = np.asarray(im)
                self.assertEqual(arr.shape, self.s.plates.shape[1:])
            # 满墨 K 通道对应灰度 0
            k_path = paths[3]
            x, y = self.s.anchors["色域边缘_K"]
            self.assertEqual(np.asarray(Image.open(k_path))[y, x], 0)

            csv_path = os.path.join(tmp, "anchors.csv")
            core.export_anchor_csv(csv_path, self.s.anchors, self.s.plates,
                                   self.report.plates_out, 300)
            with open(csv_path, encoding="utf-8-sig") as f:
                content = f.read()
            self.assertIn("四路70总量280", content)
            self.assertIn("大片深块370", content)


if __name__ == "__main__":
    unittest.main()
