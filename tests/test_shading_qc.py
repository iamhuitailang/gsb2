"""底色去除与相位相关的单元测试。"""

from __future__ import annotations

import unittest

import numpy as np

from graynoise.qc import effective_sat_level, patch_clip_stats, phase_shift
from graynoise.shading import detrend, frame_patch_stats


class SaturationTest(unittest.TestCase):
    def test_sat_threshold_scales_with_bit_depth(self) -> None:
        block16 = np.zeros((4, 4), dtype=np.uint16)
        block8 = np.zeros((4, 4), dtype=np.uint8)
        # 16-bit 下原样使用
        self.assertEqual(effective_sat_level(block16, 64500.0), 64500.0)
        # 8-bit 下按满量程比例换算
        self.assertAlmostEqual(
            effective_sat_level(block8, 64500.0), 64500.0 / 65535.0 * 255.0,
            delta=0.51,
        )
        # 阈值本就在位深范围内时不缩放
        self.assertEqual(effective_sat_level(block8, 200.0), 200.0)

    def test_patch_clip_stats_flags_near_saturation(self) -> None:
        block = np.full((10, 10), 200, dtype=np.uint8)
        block[0, 0] = 255  # 1% 像素到顶
        info = patch_clip_stats(block, 64500.0)
        self.assertEqual(info["sat_frac"], 0.01)
        self.assertEqual(info["max_value"], 255.0)


class ShadingTest(unittest.TestCase):
    def test_slow_gradient_not_counted_as_noise(self) -> None:
        rng = np.random.default_rng(0)
        h = w = 60
        ys, xs = np.meshgrid(np.linspace(-1, 1, h), np.linspace(-1, 1, w), indexing="ij")
        gradient = 200.0 * xs + 120.0 * ys + 30.0 * xs ** 2  # 缓慢底色
        noise = rng.normal(0.0, 10.0, (h, w))                  # 真实颗粒
        block = 10000.0 + gradient + noise

        stats = frame_patch_stats(block, degree=2)
        # 未去底色时标准差被梯度撑大; 去底色后应回到注入噪声的量级
        self.assertGreater(stats["raw_std"], 60.0)
        self.assertLess(abs(stats["spatial_std"] - 10.0), 1.5)
        # 底色极差被如实记录
        fitted, resid = detrend(block, 2)
        self.assertGreater(stats["shading_span"], 400.0)
        self.assertAlmostEqual(float(resid.mean()), 0.0, delta=1e-6)
        self.assertLess(float(np.abs(fitted - (10000.0 + gradient)).mean()), 2.0)

    def test_degree_zero_keeps_mean_only(self) -> None:
        block = np.full((20, 20), 5000.0)
        stats = frame_patch_stats(block, degree=0)
        self.assertEqual(stats["mean"], 5000.0)
        self.assertEqual(stats["spatial_std"], 0.0)


class PhaseShiftTest(unittest.TestCase):
    def test_known_integer_shift(self) -> None:
        rng = np.random.default_rng(1)
        ref = rng.normal(10000.0, 300.0, (120, 160))
        # 右移 1px、下移 2px, 边界填充
        moved = np.roll(np.roll(ref, 2, axis=0), 1, axis=1)
        moved[:2, :] = ref[:2, :]
        moved[:, :1] = ref[:, :1]
        dy, dx, strength = phase_shift(ref, moved)
        self.assertAlmostEqual(dy, 2.0, delta=0.35)
        self.assertAlmostEqual(dx, 1.0, delta=0.35)
        self.assertGreater(strength, 0.1)

    def test_zero_shift(self) -> None:
        rng = np.random.default_rng(2)
        ref = rng.normal(8000.0, 200.0, (96, 96))
        dy, dx, _ = phase_shift(ref, ref)
        self.assertAlmostEqual(dy, 0.0, delta=1e-9)
        self.assertAlmostEqual(dx, 0.0, delta=1e-9)


if __name__ == "__main__":
    unittest.main(verbosity=2)
