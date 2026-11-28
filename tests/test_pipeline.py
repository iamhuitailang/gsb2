"""端到端自检: 合成已知规律数据 -> 分析 -> 与真值核对。

直接运行:  python3 -m tests.test_pipeline
也可走 CLI: python3 -m graynoise.cli verify --synthetic-dir <dir>
"""

from __future__ import annotations

import json
import shutil
import tempfile
import unittest
from pathlib import Path

from graynoise.cli import main
from graynoise.config import AnalysisConfig
from graynoise.pipeline import run_analysis
from graynoise.synth import DEFAULT_SPEC, build_synthetic_dataset


class SyntheticPipelineTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="graynoise_test_"))
        self.synth_dir = self.tmp / "synthetic"
        self.synth = build_synthetic_dataset(self.synth_dir, DEFAULT_SPEC)
        self.truth = self.synth["truth"]

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _run(self) -> dict:
        return run_analysis(self.synth["config"])

    def test_fixed_seed_reproducible(self) -> None:
        """固定种子: 再生成一次, 图像像素应完全一致。"""
        again_dir = self.tmp / "synthetic_again"
        second = build_synthetic_dataset(again_dir, DEFAULT_SPEC)
        first_png = sorted((self.synth_dir / "synth_a").glob("*.png"))
        second_png = sorted((again_dir / "synth_a").glob("*.png"))
        self.assertEqual(len(first_png), len(second_png))
        for a, b in zip(first_png, second_png):
            self.assertEqual(a.read_bytes(), b.read_bytes())
        self.assertEqual(
            self.truth["seed"], second["truth"]["seed"]
        )

    def test_noise_direction_and_fit_accuracy(self) -> None:
        result = self._run()
        fit_a = result["groups"]["A_细颗粒"]["fit"]
        fit_b = result["groups"]["B_亮部噪"]["fit"]
        self.assertIsNotNone(fit_a)
        self.assertIsNotNone(fit_b)

        # 方向: 两组暗部底噪接近, B 的亮部斜率显著更大(真值为 4 倍)
        self.assertGreater(fit_b.slope, fit_a.slope * 2.0)
        true_floor = self.truth["floor_std"]
        self.assertLess(abs(fit_a.floor_std - true_floor), 6.0)
        self.assertLess(abs(fit_b.floor_std - true_floor), 6.0)

        # 拟合偏差: 斜率相对误差 <15%, 线性关系 R² > 0.95
        self.assertLess(
            abs(fit_a.slope - self.truth["slopes"]["A_细颗粒"])
            / self.truth["slopes"]["A_细颗粒"],
            0.15,
        )
        self.assertLess(
            abs(fit_b.slope - self.truth["slopes"]["B_亮部噪"])
            / self.truth["slopes"]["B_亮部噪"],
            0.15,
        )
        self.assertGreater(fit_a.r_squared, 0.95)
        self.assertGreater(fit_b.r_squared, 0.95)

    def test_one_pixel_shift_detected(self) -> None:
        result = self._run()
        records = result["groups"]["B_亮部噪"]["shift_report"]["records"]
        flagged = {r["frame"]: r for r in records if r["shift_flag"]}
        self.assertIn("frame_06.png", flagged)
        # 右移 1px: dx 估计应在 0.65~1.35, dy 接近 0
        hit = flagged["frame_06.png"]
        self.assertAlmostEqual(hit["dx"], 1.0, delta=0.35)
        self.assertAlmostEqual(hit["dy"], 0.0, delta=0.35)
        # 组 A 没有挪位帧
        a_flags = [
            r for r in result["groups"]["A_细颗粒"]["shift_report"]["records"]
            if r["shift_flag"]
        ]
        self.assertEqual(a_flags, [])

    def test_near_saturation_block_untrusted(self) -> None:
        result = self._run()
        for group_name in result["groups"]:
            summaries = {
                s.patch: s for s in result["groups"][group_name]["summaries"]
            }
            target = summaries[self.truth["near_saturated_patch"]]
            self.assertFalse(
                target.trusted,
                msg=f"{group_name} 的最亮块应被判不可信",
            )
            self.assertTrue(any("饱和" in r for r in target.reasons))
            # 次亮块(61000)与暗块仍可信, 拟合曲线仍覆盖到高亮度区
            self.assertTrue(summaries["patch_00"].trusted)
            self.assertTrue(summaries["patch_09"].trusted)
            self.assertGreaterEqual(
                next(
                    s.mean_level for s in result["groups"][group_name]["summaries"]
                    if s.patch == "patch_09"
                ),
                55000.0,
            )

    def test_exclude_frame_and_rerun(self) -> None:
        """手动排除帧后重算: 样本数再减一, 运行目录是全新的。

        组 B 的 frame_06 因 1px 位移已被自动排除(暗块 n=7);
        再手动排除另一帧后应为 n=6。
        """
        first = self._run()
        first_dir = first["run_dir"]
        b_before = {s.patch: s for s in first["groups"]["B_亮部噪"]["summaries"]}
        self.assertEqual(b_before["patch_00"].n_frames, DEFAULT_SPEC.n_frames - 1)

        config = AnalysisConfig.load(first_dir / "config_used.json")
        config.exclusions.frames = ["frame_00.png"]
        second = run_analysis(config)
        self.assertNotEqual(second["run_dir"], first_dir)
        self.assertTrue(first_dir.exists())  # 旧目录原样保留

        b_after = {s.patch: s for s in second["groups"]["B_亮部噪"]["summaries"]}
        self.assertEqual(
            b_after["patch_00"].n_frames, DEFAULT_SPEC.n_frames - 2
        )
        # 复制进新目录的配置确实带排除项, 旧配置不带
        used = json.loads((second["run_dir"] / "config_used.json").read_text("utf-8"))
        self.assertEqual(used["exclusions"]["frames"], ["frame_00.png"])
        old_used = json.loads((first_dir / "config_used.json").read_text("utf-8"))
        self.assertEqual(old_used["exclusions"]["frames"], [])

    def test_reset_sampling_ranges_keeps_old_run_untouched(self) -> None:
        """重新设置取样范围后重跑: 新运行目录独立, 旧产物不被修改或复用。"""
        first = self._run()
        first_dir = first["run_dir"]
        first_files = {p.name: p.read_bytes() for p in first_dir.iterdir()}

        config = AnalysisConfig.load(first_dir / "config_used.json")
        # 把所有采样框向内收缩 10px, 模拟重新框选
        for patch in config.patches:
            patch.x0 += 10
            patch.y0 += 10
            patch.x1 -= 10
            patch.y1 -= 10
        second = run_analysis(config)

        # 目录相互独立
        self.assertNotEqual(second["run_dir"], first_dir)
        self.assertTrue(first_dir.exists())
        # 旧目录文件内容逐字节未变, 新结果没有混入旧目录
        for name, content in first_files.items():
            self.assertEqual((first_dir / name).read_bytes(), content)
        # 新目录里的配置反映新采样框
        used = json.loads((second["run_dir"] / "config_used.json").read_text("utf-8"))
        self.assertEqual(used["patches"][0]["x0"], 40 + 10)
        self.assertEqual(used["patches"][0]["x1"], 140 - 10)
        old_used = json.loads((first_dir / "config_used.json").read_text("utf-8"))
        self.assertEqual(old_used["patches"][0]["x0"], 40)

    def test_outputs_complete(self) -> None:
        result = self._run()
        expected = {
            "config_used.json", "run_manifest.json", "patches_overview.png",
            "shifts.csv", "saturation.csv", "per_frame_records.csv",
            "noise_fit.json", "noise_curve.png", "deviations.png",
        }
        names = {p.name for p in result["run_dir"].iterdir()}
        for group in self.synth["config"].groups:
            expected.add(f"summary_{group.name}.csv")
        self.assertTrue(expected.issubset(names), msg=expected - names)

    def test_cli_verify_exit_zero(self) -> None:
        verify_dir = self.tmp / "cli_synth"
        rc = main(["verify", "--synthetic-dir", str(verify_dir)])
        self.assertEqual(rc, 0)
        report = json.loads(
            (verify_dir / "runs").glob("run_*").__next__()
            .joinpath("verify_report.json").read_text("utf-8")
        )
        self.assertTrue(report["all_passed"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
