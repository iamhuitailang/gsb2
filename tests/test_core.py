"""核心逻辑单元测试：python -m unittest discover -s tests -v"""

import os
import sys
import tempfile
import unittest

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from ducking_tool.audio_io import (  # noqa: E402
    Audio, load_audio, resample_linear, unique_path, write_wav,
)
from ducking_tool.envelope import (  # noqa: E402
    DuckParams, ManualRegion, build_envelope,
)
from ducking_tool.render import Session, Track, render_mix  # noqa: E402
from ducking_tool.synth import (  # noqa: E402
    make_long_pause, make_music, make_voice_intermittent,
)
from ducking_tool.vad import VadParams, detect_voice  # noqa: E402

SR = 24000


def _audio(samples: np.ndarray, name: str = "t.wav") -> Audio:
    return Audio(samples=samples, sr=SR, source_path=name, name=name)


class TestVAD(unittest.TestCase):
    def test_detects_six_blocks_with_default_gap(self):
        voice = make_voice_intermittent(SR)
        res = detect_voice(voice, SR, VadParams(sensitivity=60, gap_ms=250))
        # 0.3s 短停顿会被 250ms 接近合并；长停顿 1.2s 一定分开。
        self.assertGreaterEqual(len(res.segments), 2)
        self.assertLessEqual(len(res.segments), 6)
        for s, e in res.segments:
            self.assertLess(s, e)
            self.assertGreaterEqual(s, 0.0)
            self.assertLessEqual(e, voice.shape[0] / SR)

    def test_gap_zero_keeps_blocks_apart(self):
        voice = make_voice_intermittent(SR)
        merged = detect_voice(voice, SR, VadParams(sensitivity=60, gap_ms=250))
        split = detect_voice(voice, SR, VadParams(sensitivity=60, gap_ms=0))
        self.assertGreaterEqual(len(split.segments), len(merged.segments))

    def test_silence_no_segments(self):
        silence = np.zeros((SR, 1), dtype=np.float32)
        res = detect_voice(silence, SR, VadParams(sensitivity=95))
        self.assertEqual(res.segments, [])

    def test_sensitivity_direction(self):
        # 低灵敏度阈值更高，检出的段不应多于高灵敏度
        voice = make_voice_intermittent(SR)
        hi = detect_voice(voice, SR, VadParams(sensitivity=90, gap_ms=0))
        lo = detect_voice(voice, SR, VadParams(sensitivity=10, gap_ms=0))
        self.assertGreaterEqual(len(hi.segments), len(lo.segments))


class TestEnvelope(unittest.TestCase):
    def test_duck_level_inside_voice(self):
        n = SR * 2
        env = build_envelope(n, SR, [(0.5, 1.5)],
                             DuckParams(duck_db=-18, lead_in_s=0.1,
                                        release_s=0.2))
        mid = int(1.0 * SR)
        self.assertAlmostEqual(float(env.gain_db[mid]), -18.0, places=4)
        self.assertAlmostEqual(float(env.gain_amp[mid, 0]),
                               10 ** (-18 / 20), places=3)

    def test_unity_outside_region(self):
        n = SR * 2
        env = build_envelope(n, SR, [(0.5, 1.0)],
                             DuckParams(lead_in_s=0.1, release_s=0.1))
        self.assertEqual(float(env.gain_db[0]), 0.0)
        self.assertEqual(float(env.gain_db[-1]), 0.0)

    def test_no_step_discontinuity(self):
        n = SR * 4
        env = build_envelope(
            n, SR, [(0.5, 1.0), (1.2, 1.8), (3.0, 3.5)],
            DuckParams(duck_db=-20, lead_in_s=0.2, release_s=0.8))
        step = SR // 1000
        max_delta = float(np.max(np.abs(np.diff(env.gain_amp[::step, 0]))))
        self.assertLessEqual(max_delta, 0.02)

    def test_close_segments_merge_and_keep_ducked(self):
        # 两段间隔 0.3s，release 0.8 -> 合并为一组，间隙中点仍处于压低态
        n = SR * 4
        env = build_envelope(
            n, SR, [(0.5, 1.0), (1.3, 1.8)],
            DuckParams(duck_db=-18, lead_in_s=0.1, release_s=0.8))
        mid = int(1.15 * SR)
        self.assertLess(float(env.gain_db[mid]), -10.0)
        self.assertEqual(len(env.auto_groups), 1)

    def test_manual_keep_overrides_auto(self):
        n = SR * 3
        manual = [ManualRegion(0.6, 0.9, "keep")]
        env = build_envelope(n, SR, [(0.3, 2.0)],
                             DuckParams(duck_db=-18, lead_in_s=0.1,
                                        release_s=0.1), manual)
        self.assertAlmostEqual(float(env.gain_db[int(0.75 * SR)]), 0.0,
                               places=4)

    def test_manual_duck_outside_voice(self):
        n = SR * 3
        manual = [ManualRegion(2.0, 2.5, "duck")]
        env = build_envelope(n, SR, [],
                             DuckParams(duck_db=-18), manual)
        self.assertAlmostEqual(float(env.gain_db[int(2.25 * SR)]), -18.0,
                               places=4)

    def test_manual_region_validation(self):
        with self.assertRaises(ValueError):
            ManualRegion(1.0, 1.0, "keep")
        with self.assertRaises(ValueError):
            ManualRegion(0.0, 1.0, "nope")


class TestRender(unittest.TestCase):
    def _session(self, music_start=0.0, music_dur=12.0):
        voice = _audio(make_voice_intermittent(SR))
        music = _audio(make_music(SR, music_dur))
        return Session(
            voice=Track(voice, start=0.0),
            music=Track(music, start=music_start),
            vad_params=VadParams(60, 250),
            duck_params=DuckParams(-18, 0.25, 0.8),
        )

    def test_timeline_length_rule(self):
        s = self._session(music_start=1.0)  # 音乐晚于旁白开头
        r = render_mix(s)
        expected = max(s.voice.audio.duration, 1.0 + s.music.audio.duration)
        self.assertAlmostEqual(r.duration, expected, places=3)

    def test_music_ends_first_leaves_voice_tail(self):
        s = self._session(music_dur=3.0)  # 音乐先结束
        r = render_mix(s)
        self.assertAlmostEqual(r.duration, s.voice.audio.duration, places=3)
        tail = r.mix[int(3.1 * SR):, 0]
        # 音乐结束后的尾部仍有旁白能量，不是全零
        self.assertGreater(float(np.sqrt(np.mean(tail ** 2))), 0.01)

    def test_deterministic_byte_identical(self):
        s = self._session()
        r1, r2 = render_mix(s), render_mix(s)
        self.assertTrue(np.array_equal(r1.mix, r2.mix))

    def test_no_hard_clipping(self):
        s = self._session()
        s.voice.gain_db = 6.0
        s.music.gain_db = 6.0
        r = render_mix(s)
        self.assertLessEqual(float(np.max(np.abs(r.mix))),
                             10 ** (-1 / 20) + 1e-6)

    def test_manual_only_affects_its_window(self):
        # 人工区域只应改变包络在自身窗口（含 50ms 缓动）内的值；
        # 注意混音层还有全局峰值保护，故在包络层比较。
        s = self._session()
        before = render_mix(s)
        s.manual = [ManualRegion(0.2, 0.4, "keep")]
        after = render_mix(s)
        margin = int(0.06 * SR)
        inside = slice(int(0.2 * SR) - margin, int(0.4 * SR) + margin)
        outside = slice(int(5.0 * SR), int(5.5 * SR))
        self.assertFalse(np.array_equal(
            before.envelope.gain_db[inside], after.envelope.gain_db[inside]))
        self.assertTrue(np.array_equal(
            before.envelope.gain_db[outside],
            after.envelope.gain_db[outside]))

    def test_stereo_and_mono_mix_down(self):
        # 单声道旁白 + 立体声音乐 -> 立体声输出，两声道都被同一条包络压低
        voice = _audio(make_voice_intermittent(SR))
        music_mono = make_music(SR, 12.0)
        music = _audio(np.repeat(music_mono, 2, axis=1), "stereo.wav")
        s = Session(voice=Track(voice), music=Track(music),
                    vad_params=VadParams(60, 250),
                    duck_params=DuckParams(-18, 0.25, 0.8))
        r = render_mix(s)
        self.assertEqual(r.mix.shape[1], 2)
        mid = int(1.0 * SR)
        self.assertLess(float(np.max(np.abs(r.mix[mid]))),
                        float(np.max(np.abs(music.samples[mid]))) * 0.5)


class TestIO(unittest.TestCase):
    def test_write_never_overwrites(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "x.wav")
            x = np.zeros((100, 1), dtype=np.float32)
            p1 = write_wav(x, SR, path)
            p2 = write_wav(x, SR, path)
            self.assertNotEqual(p1, p2)
            self.assertTrue(os.path.exists(p1))
            self.assertTrue(os.path.exists(p2))
            with self.assertRaises(FileExistsError):
                write_wav(x, SR, path, overwrite="error")

    def test_roundtrip_wav(self):
        with tempfile.TemporaryDirectory() as d:
            sig = (0.5 * np.sin(
                2 * np.pi * 440 * np.arange(SR) / SR)).astype(np.float32)[:, None]
            path = write_wav(sig, SR, os.path.join(d, "tone.wav"))
            back = load_audio(path)
            self.assertEqual(back.sr, SR)
            self.assertEqual(back.channels, 1)
            # 16bit 往返误差很小
            self.assertLess(float(np.max(np.abs(back.samples - sig))), 0.001)

    def test_resample(self):
        x = np.ones((1000, 1), dtype=np.float32)
        y = resample_linear(x, 1000, 2000)
        self.assertEqual(y.shape[0], 2000)
        np.testing.assert_allclose(y[:, 0], 1.0, atol=1e-6)

    def test_unique_path(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "a.wav")
            self.assertEqual(unique_path(p), p)
            open(p, "w").close()
            self.assertEqual(unique_path(p), os.path.join(d, "a-1.wav"))


class TestSynth(unittest.TestCase):
    def test_long_pause_contains_silence(self):
        x = make_long_pause(SR)[:, 0]
        mid = x[int(2.0 * SR):int(2.8 * SR)]
        self.assertEqual(float(np.max(np.abs(mid))), 0.0)

    def test_generated_shapes(self):
        self.assertEqual(make_voice_intermittent(SR).shape[1], 1)
        self.assertEqual(make_music(SR, 5.0).shape[0], 5 * SR)


if __name__ == "__main__":
    unittest.main(verbosity=2)
