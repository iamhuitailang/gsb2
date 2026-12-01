"""bedfill 的单元/属性测试 + 演示目录端到端校验。

运行: python -m pytest tests/ -q
(或: python -m unittest discover -s tests -v)
"""
from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

import numpy as np

from bedfill import synth
from bedfill.filler import build_fill
from bedfill.planner import plan_region
from bedfill.pipeline import run_demo
from bedfill.spec import Material, Region, Spec, Ref, load_spec, clamp_fades
from bedfill.verify import verify_demo
from bedfill.wavio import read_wav_int16, write_wav_int16


def _stereo_signal(n: int, sr: int = 44100, seed: int = 0, freq: float = 220.0) -> np.ndarray:
    """造一段有明显相邻跳变的立体声测试信号 (左右不同, 便于查声道关系)。"""
    rng = np.random.default_rng(seed)
    t = np.arange(n) / sr
    l = 0.35 * np.sin(2 * np.pi * freq * t) + 0.05 * rng.standard_normal(n)
    r = 0.30 * np.sin(2 * np.pi * freq * 1.01 * t + 0.4) + 0.05 * rng.standard_normal(n)
    x = np.stack([l, r], axis=1)
    return np.clip(np.rint(x * 32767), -32768, 32767).astype(np.int16)


class WavIoTests(unittest.TestCase):
    def test_stereo_roundtrip_exact(self):
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "a.wav"
            x = _stereo_signal(1000, seed=7)
            write_wav_int16(p, 44100, x)
            sr, y = read_wav_int16(p)
            self.assertEqual(sr, 44100)
            self.assertTrue(np.array_equal(x, y))
            with __import__("wave").open(str(p), "rb") as w:
                self.assertEqual(w.getnchannels(), 2)
                self.assertEqual(w.getsampwidth(), 2)
                self.assertEqual(w.getframerate(), 44100)

    def test_float_input_scaled(self):
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "f.wav"
            x = np.zeros((16, 2), dtype=np.float64)
            x[0, 0] = 1.0
            x[1, 1] = -1.0
            write_wav_int16(p, 8000, x)
            sr, y = read_wav_int16(p)
            self.assertEqual(sr, 8000)
            self.assertEqual(y[0, 0], 32767)
            self.assertEqual(y[1, 1], -32768)


class ClampFadesTests(unittest.TestCase):
    def test_within_length_unchanged(self):
        self.assertEqual(clamp_fades(100, 100, 1000), (100, 100))

    def test_overflow_scaled_and_contained(self):
        fi, fo = clamp_fades(5000, 5000, 700)
        self.assertLessEqual(fi + fo, 700)
        self.assertGreater(fi, 0)
        self.assertGreater(fo, 0)

    def test_tiny_fade_dropped(self):
        self.assertEqual(clamp_fades(1, 0, 100), (0, 0))


class PlannerTests(unittest.TestCase):
    def _spec_with_ref(self, tmp: Path, ref_len: int) -> Spec:
        write_wav_int16(tmp / "ref.wav", 44100, _stereo_signal(ref_len, seed=3))
        # plan_region 只需要 refs 与规格目录/默认淡化; 直接构造 Spec。
        return Spec(
            path=tmp / "s.json",
            source="src.wav",
            refs={"r": Ref(id="r", file="ref.wav", start=0, end=ref_len)},
            regions=(),
            fade_in_ms=0.0,
            fade_out_ms=0.0,
        )

    def test_repeat_ref_pieces_exact_and_repeat_positions(self):
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            spec = self._spec_with_ref(tmp, 300)
            region = Region(
                id="x", start=1000, end=1700,
                material=Material(mode="repeat_ref", ref_id="r"),
                fade_in_ms=0, fade_out_ms=0,
            )
            plan = plan_region(region, spec, 44100)
            self.assertEqual(plan.length, 700)
            self.assertEqual(
                [(p.dest_start, p.dest_end) for p in plan.pieces],
                [(0, 300), (300, 600), (600, 700)],
            )
            self.assertEqual([p.pass_index for p in plan.pieces], [0, 1, 2])
            self.assertEqual([p.kind for p in plan.pieces],
                             ["direct", "repeat", "repeat"])
            self.assertEqual([b.dest_offset for b in plan.boundaries], [300, 600])
            self.assertEqual([b.absolute_sample for b in plan.boundaries],
                             [1300, 1600])

    def test_concat_refs_cycle(self):
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            write_wav_int16(tmp / "a.wav", 44100, _stereo_signal(100, seed=1))
            write_wav_int16(tmp / "b.wav", 44100, _stereo_signal(150, seed=2))
            spec_dict = {
                "source": "src.wav",
                "refs": {
                    "a": {"file": "a.wav", "start": 0, "end": 100},
                    "b": {"file": "b.wav", "start": 0, "end": 150},
                },
                "regions": [{
                    "id": "x", "start": 0, "end": 400,
                    "material": {"mode": "concat_refs", "ref_ids": ["a", "b"],
                                "loop": True},
                }],
            }
            (tmp / "s.json").write_text(json.dumps(spec_dict), encoding="utf-8")
            spec = load_spec(tmp / "s.json")
            plan = plan_region(spec.regions[0], spec, 44100)
            ranges = [(p.ref_id, p.dest_start, p.dest_end, p.kind)
                      for p in plan.pieces]
            self.assertEqual(ranges, [
                ("a", 0, 100, "direct"),
                ("b", 100, 250, "concat"),
                ("a", 250, 350, "cycle"),
                ("b", 350, 400, "cycle"),
            ])
            self.assertEqual([b.dest_offset for b in plan.boundaries],
                             [100, 250, 350])

    def test_concat_no_loop_short_raises(self):
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            write_wav_int16(tmp / "a.wav", 44100, _stereo_signal(100))
            spec_dict = {
                "source": "src.wav",
                "refs": {"a": {"file": "a.wav", "start": 0, "end": 100}},
                "regions": [{
                    "id": "x", "start": 0, "end": 400,
                    "material": {"mode": "concat_refs", "ref_ids": ["a"],
                                 "loop": False},
                }],
            }
            (tmp / "s.json").write_text(json.dumps(spec_dict), encoding="utf-8")
            spec = load_spec(tmp / "s.json")
            with self.assertRaises(ValueError):
                plan_region(spec.regions[0], spec, 44100)

    def test_overlapping_regions_rejected(self):
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            spec_dict = {
                "source": "src.wav",
                "refs": {},
                "regions": [
                    {"id": "a", "start": 0, "end": 100,
                     "material": {"mode": "repeat_ref", "ref_id": "r"}},
                    {"id": "b", "start": 50, "end": 200,
                     "material": {"mode": "repeat_ref", "ref_id": "r"}},
                ],
            }
            (tmp / "s.json").write_text(json.dumps(spec_dict), encoding="utf-8")
            with self.assertRaises(Exception):
                load_spec(tmp / "s.json")


class FillPropertyTests(unittest.TestCase):
    """用手工构造的信号验证核心不变量 (不依赖合成器参数)。"""

    def _build_case(self, tmp: Path, *, gap: int = 48, fade_ms: float = 6.0):
        sr = 44100
        n = 4000
        src = _stereo_signal(n, sr, seed=11)
        # 在两个区之间的 gap 里放一个"未选中讲话"式的强信号标记 (直接改样本)。
        g0, g1 = 1500, 1500 + gap
        a0, a1 = 1400, g0
        b0, b1 = g1, g1 + 700
        src[g0:g1] = np.array([[12345, -6789]] * gap, dtype=np.int16)
        write_wav_int16(tmp / "src.wav", sr, src)
        write_wav_int16(tmp / "ref.wav", sr, _stereo_signal(500, sr, seed=22))
        spec_dict = {
            "source": "src.wav",
            "sample_rate": sr,
            "fade_in_ms": fade_ms, "fade_out_ms": fade_ms,
            "refs": {"r": {"file": "ref.wav", "start": 0, "end": 500}},
            "regions": [
                {"id": "A", "start": a0, "end": a1,
                 "material": {"mode": "repeat_ref", "ref_id": "r"}},
                {"id": "B", "start": b0, "end": b1,
                 "material": {"mode": "repeat_ref", "ref_id": "r"}},
            ],
        }
        (tmp / "spec.json").write_text(json.dumps(spec_dict), encoding="utf-8")
        return (tmp / "spec.json"), src, (a0, a1), (b0, b1), (g0, g1)

    def test_length_preserved_and_gap_exact(self):
        with tempfile.TemporaryDirectory() as td:
            spec_path, src, A, B, G = self._build_case(Path(td))
            out = build_fill(spec_path)
            self.assertEqual(out.filled.shape[0], src.shape[0])
            g0, g1 = G
            self.assertTrue(np.array_equal(out.filled[g0:g1], src[g0:g1]))
            # 两个区并集之外全部不变
            mask = np.ones(src.shape[0], dtype=bool)
            mask[A[0]:A[1]] = False
            mask[B[0]:B[1]] = False
            self.assertTrue(np.array_equal(out.filled[mask], src[mask]))
            # 报告声明的改动范围自洽
            self.assertTrue(out.diff["length_preserved"])
            self.assertTrue(out.diff["all_changes_inside_allowed_ranges"])

    def test_extreme_fade_never_spills_outside_regions(self):
        with tempfile.TemporaryDirectory() as td:
            spec_path, src, A, B, G = self._build_case(Path(td), gap=48, fade_ms=500.0)
            out = build_fill(spec_path)
            g0, g1 = G
            self.assertTrue(np.array_equal(out.filled[g0:g1], src[g0:g1]))
            mask = np.ones(src.shape[0], dtype=bool)
            mask[A[0]:A[1]] = False
            mask[B[0]:B[1]] = False
            self.assertTrue(np.array_equal(out.filled[mask], src[mask]))

    def test_stereo_channels_come_from_same_frames(self):
        with tempfile.TemporaryDirectory() as td:
            spec_path, src, A, B, G = self._build_case(Path(td), fade_ms=0.5)
            out = build_fill(spec_path)
            # 纯底声中段应与参考按 pieces 重建结果逐样本一致, 且左右不同
            plan = out.plans[0]
            fi, fo = plan.fade_in, plan.fade_out
            self.assertGreater(fi + fo, 0)
            r0, r1 = A
            mid = out.filled[r0 + fi:r1 - fo]
            ref_sr, ref_x = read_wav_int16(Path(td) / "ref.wav")
            bed_mid = ref_x[fi:plan.length - fo]  # A 区长 100, ref 500 直接取前 L
            self.assertEqual(mid.shape[0], bed_mid.shape[0])
            self.assertGreater(mid.shape[0], 0)
            self.assertTrue(np.array_equal(mid, bed_mid))
            self.assertFalse(np.array_equal(ref_x[:, 0], ref_x[:, 1]))

    def test_seam_jump_metric_smoother_than_zero_on_peak_cut(self):
        """在强样本切点上, 补底声名义接缝跳变必须小于直接填零。"""
        with tempfile.TemporaryDirectory() as td:
            sr = 44100
            n = 3000
            src = _stereo_signal(n, sr, seed=31, freq=120)
            write_wav_int16(Path(td) / "src.wav", sr, src)
            write_wav_int16(Path(td) / "ref.wav", sr, _stereo_signal(800, sr, seed=32))
            # 选一个强峰做左切点 r0 = p+1
            p = 1200 + int(np.argmax(np.abs(src[1200:1300, 0])))
            r0, r1 = p + 1, p + 900
            spec_dict = {
                "source": "src.wav", "sample_rate": sr,
                "fade_in_ms": 20, "fade_out_ms": 20,
                "refs": {"r": {"file": "ref.wav", "start": 0, "end": 800}},
                "regions": [{"id": "q", "start": int(r0), "end": int(r1),
                             "material": {"mode": "repeat_ref", "ref_id": "r"}}],
            }
            sp = Path(td) / "s.json"
            sp.write_text(json.dumps(spec_dict), encoding="utf-8")
            out = build_fill(sp)
            left = out.diff["regions"][0]["seams"][0]
            self.assertLess(left["filled_bed"]["max_abs_delta"],
                            left["zero_fill"]["max_abs_delta"])


class DemoEndToEndTests(unittest.TestCase):
    """跑完整 demo 编排并要求 verify 全绿 (覆盖需求 5、6 的完整链路)。"""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="bedfill_demo_")
        cls.report = run_demo(cls.tmp)

    def test_verify_report_all_pass(self):
        failed = [c for c in self.report["checks"] if not c["ok"]]
        self.assertEqual(failed, [], msg=json.dumps(failed, ensure_ascii=False, indent=2))
        self.assertTrue(self.report["ok"])

    def test_demo_files_on_disk(self):
        d = Path(self.tmp)
        for name in ["wind_interview.wav", "bed_wind.wav", "bed_wind_short.wav",
                     "close_gap.wav", "demo_spec.json", "first_only_spec.json",
                     "close_gap_spec.json", "manifest.json",
                     "wind_interview_filled.wav",
                     "wind_interview_fill_first.wav", "close_gap_filled.wav",
                     "close_gap_gap_compare.csv", "verify_report.json",
                     "wind_interview_fill_first_comparison.png",
                     "close_gap_gap48_compare.png"]:
            self.assertTrue((d / name).exists(), name)
        # 试听片段: full 规格 2 个区域 + first 规格 1 个 + close 规格 2 个 = 5 个 after
        clips = list((d / "audition").rglob("*__after.wav"))
        self.assertEqual(len(clips), 5, [str(c) for c in clips])

    def test_verify_entrypoint_rerunnable(self):
        report = verify_demo(self.tmp)
        self.assertTrue(report["ok"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
