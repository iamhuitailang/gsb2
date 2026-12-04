"""核心分析逻辑测试：python -m unittest discover -s tests -v"""
import unittest

import numpy as np

from seam_checker import analysis as an
from seam_checker import patterns
from seam_checker.geometry import (TRANSFORMS, compose_grid, inverse_point,
                                   roll_tile, transform)
from seam_checker.markup import render_clean, render_marked


def run(src, cols=3, rows=3, **kw):
    tiles = [src.copy() for _ in range(cols * rows)]
    metas = [{"rot": 0, "flip_h": False,
              "src_h": src.shape[0], "src_w": src.shape[1]}
             for _ in tiles]
    canvas = compose_grid(tiles, cols, rows)
    report = an.analyze(tiles, cols, rows, metas, **kw)
    return canvas, report


class GeometryTests(unittest.TestCase):
    def test_inverse_point_roundtrip(self):
        h, w = 30, 40
        for r, fh in TRANSFORMS:
            if r in (1, 3) and h != w:
                continue  # 非方形不允许 90/270
            arr = np.arange(h * w * 4, dtype=np.uint8).reshape(h, w, 4)
            out = transform(arr, r, fh)
            oh, ow = out.shape[:2]
            for y in (0, oh // 2, oh - 1):
                for x in (0, ow // 2, ow - 1):
                    oy, ox = inverse_point(y, x, r, fh, h, w)
                    self.assertTrue(0 <= oy < h and 0 <= ox < w)
                    np.testing.assert_array_equal(out[y, x], arr[oy, ox])

    def test_roll_does_not_change_seam_set(self):
        # 周期换起点只让内容在瓦片内轮转：对连续纹样，接缝得分应保持一致。
        src = patterns.diagonal(64)
        metas = [{"rot": 0, "flip_h": False, "src_h": 64, "src_w": 64}
                 for _ in range(4)]
        r1 = an.analyze([src.copy() for _ in range(4)], 2, 2, metas)
        rolled = [roll_tile(src.copy(), 17, 23) for _ in range(4)]
        r2 = an.analyze(rolled, 2, 2, metas)
        self.assertEqual(r1["summary"]["color_flags"],
                         r2["summary"]["color_flags"])
        self.assertEqual(r1["summary"]["orientation_flags"],
                         r2["summary"]["orientation_flags"])

    def test_non_square_dimensions(self):
        arr = np.zeros((20, 40, 4), dtype=np.uint8)
        arr[:, :, 3] = 255
        out = transform(arr, 2, True)
        self.assertEqual(out.shape, (20, 40, 4))
        out0 = transform(arr, 0, False)
        self.assertEqual(out0.shape, (20, 40, 4))


class SeamAnalysisTests(unittest.TestCase):
    def test_folded_diagonal_flags_orientation_not_color(self):
        src = patterns.folded_diagonal(96)
        canvas, report = run(src)
        kinds = {f["kind"] for f in report["flags"]}
        self.assertIn("orientation", kinds,
                      "折向斜线必须报出走向不连续")
        # 折向两侧颜色完全一致，不应出现颜色跳变
        self.assertNotIn("color", kinds)
        long_runs = [f for f in report["flags"]
                     if f["kind"] == "orientation" and f["shape"] == "long"]
        self.assertTrue(long_runs, "折线应表现为长段走向偏离，而不是毛点")

    def test_correct_diagonal_is_clean(self):
        src = patterns.diagonal(96)
        _, report = run(src)
        self.assertEqual(report["summary"]["orientation_flags"], 0)
        self.assertEqual(report["summary"]["color_flags"], 0)

    def test_noisy_dot_is_speckle(self):
        src = patterns.dots(96, transparent=True, noisy_edges=True)
        _, report = run(src)
        speckles = [f for f in report["flags"] if f["shape"] == "speckle"]
        self.assertTrue(speckles, "切边单毛点必须归类为 speckle")
        for f in speckles:
            self.assertEqual(f["length"], 1)

    def test_transparent_seams_marked_limited(self):
        src = patterns.dots(64, transparent=True, noisy_edges=False)
        _, report = run(src)
        limited = sum(len(s["limited"])
                      for s in report["seams_v"] + report["seams_h"])
        self.assertGreater(limited, 0, "透明底接缝必须标注证据有限")
        endpoints = sum(len(s["endpoint_limited"])
                        for s in report["seams_v"] + report["seams_h"])
        self.assertGreater(endpoints, 0)

    def test_interlace_seams_continuous(self):
        src = patterns.interlace(96)
        _, report = run(src)
        self.assertEqual(report["summary"]["orientation_flags"], 0)
        self.assertEqual(report["summary"]["color_flags"], 0)

    def test_thresholds_separate_two_flag_types(self):
        # 把颜色阈值调到极低：正确斜纹的软抗锯齿边缘会产生颜色类标记，
        # 但走向仍然连续，用于验证两类结果独立
        src = patterns.diagonal(96)
        _, strict = run(src, color_limit=8)
        _, normal = run(src, color_limit=60)
        self.assertGreaterEqual(
            strict["summary"]["color_flags"], normal["summary"]["color_flags"])
        self.assertEqual(strict["summary"]["orientation_flags"], 0)

    def test_corner_report_source_coordinates(self):
        src = patterns.folded_diagonal(64)
        canvas, report = run(src, cols=2, rows=2)
        self.assertEqual(len(report["corners"]), 1)
        corner = report["corners"][0]
        self.assertEqual(corner["canvas_point"], [64, 64])
        for name in ("tl", "tr", "bl", "br"):
            pt = corner["cells"][name]["source_point"]
            self.assertTrue(all(0 <= v < 64 for v in pt))
        # 折向纹在角点的竖接缝局部走向夹角应当超阈
        self.assertIsNotNone(corner["vertical_seam"]["angle_mean"])
        self.assertGreater(corner["vertical_seam"]["angle_mean"], 25)


class CutCandidateTests(unittest.TestCase):
    def test_current_offset_ranked_for_clean_pattern(self):
        src = patterns.diagonal(64)
        best, worst = an.cut_candidates(src, "v")
        # 完美无缝纹：任意切边都应是零分，不存在“可疑切边”
        self.assertTrue(all(c["combined"] == 0.0 for c in best))
        self.assertTrue(all(w["combined"] == 0.0 for w in worst))

    def test_noisy_dot_cut_identifies_bad_edge(self):
        src = patterns.dots(64, noisy_edges=True)
        best, worst = an.cut_candidates(src, "v")
        # 毛点原在列 0；roll(-k) 后它落到列 n-k，因此 offset=n-1
        # 把毛点重新带回切边，是最差切边之一
        self.assertIn(src.shape[1] - 1, [w["offset"] for w in worst])
        # 最佳切边应是零分（没有毛点、点阵本身无缝）
        self.assertEqual(best[0]["combined"], 0.0)


class MarkupTests(unittest.TestCase):
    def test_render_both_versions(self):
        src = patterns.folded_diagonal(64)
        canvas, report = run(src, cols=3, rows=3)
        marked = render_marked(canvas, report, 3, 3)
        clean = render_clean(canvas)
        # 宽度一致；标记版多出底部图例行
        self.assertEqual(marked.width, clean.width)
        self.assertGreater(marked.height, clean.height)
        self.assertEqual(marked.mode, "RGB")

    def test_toggle_hides_orientation_layer(self):
        src = patterns.folded_diagonal(64)
        canvas, report = run(src, cols=3, rows=3)
        full = render_marked(canvas, report, 3, 3)
        no_ori = render_marked(canvas, report, 3, 3,
                               show_orientation=False)
        diff = np.abs(np.asarray(full, dtype=int)
                      - np.asarray(no_ori, dtype=int)).sum()
        self.assertGreater(diff, 0)


if __name__ == "__main__":
    unittest.main()
