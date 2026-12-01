"""合成试验素材 (全部本地确定性生成, 不需要外部音频)。

产物 (默认写到 artifacts/demo/):
- ``wind_interview.wav``   3 秒双声道: 立体声低风声 + 两段模拟说话;
- ``bed_wind.wav``         2 秒纯立体声底声 (长参考);
- ``bed_wind_short.wav``   0.36 秒短底声 (用来演示参考不够长时的重复);
- ``close_gap.wav``        1.6 秒: 连续模拟说话, 两个替换区中间只隔 48 帧;
- ``demo_spec.json``       两个替换区都补 (短参考循环 + 多段拼接);
- ``first_only_spec.json`` 只补第一段 (需求 5 的对照);
- ``close_gap_spec.json``  近距双区对照 (需求 6);
- ``manifest.json``        精确布局 (采样点下标), 供校验脚本使用。
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np

from .wavio import write_wav_int16

SR = 44100

# 主录音布局 (帧)。说话信号比"选中替换区"略宽, 切点在边缘高振幅样本附近选取。
MAIN_FRAMES = SR * 3  # 132300 = 3.0s
S1_PLACE, S1_LEN = 12800, 44000   # 模拟说话 1 占据 [12800, 56800)
S2_PLACE, S2_LEN = 70000, 40000   # 模拟说话 2 占据 [70000, 110000)

# 近距对照布局: 两个替换区之间恰好 48 帧未选中样本。
CG_FRAMES = 70560                 # 1.6s
CG_SPEECH_PLACE, CG_SPEECH_LEN = 16000, 36000
GAP_START, GAP_END = 30000, 30048       # 中间 48 帧
A_START, A_END = 29300, GAP_START        # 替换区 A, 长 700
B_START, B_END = GAP_END, 30748         # 替换区 B, 长 700


def _moving_average(x: np.ndarray, taps: int) -> np.ndarray:
    kernel = np.ones(taps, dtype=np.float64) / taps
    return np.convolve(x, kernel, mode="same")


def make_wind(n: int, sr: int, rng: np.random.Generator, target_peak: float = 0.16) -> np.ndarray:
    """生成立体声低风声: 布朗噪声主体 + 滑动平均低通 + 慢速阵风 + 低频风鸣。

    左右使用独立随机流和不同的阵风相位/风鸣频率, 因此是真正的立体声
    (有左右关系), 但共享同样的低频结构, 听感是同一片风。
    """
    t = np.arange(n, dtype=np.float64) / sr
    out = np.zeros((n, 2), dtype=np.float64)
    for ch in range(2):
        r = np.random.default_rng(int(rng.integers(0, 2**31 - 1)) + ch * 7919)
        brown = np.cumsum(r.standard_normal(n))
        # 去掉线性漂移, 避免累积量把电平推爆。
        coef = np.polyfit(np.arange(n), brown, 1)
        brown -= np.polyval(coef, np.arange(n))
        brown /= max(1e-9, np.abs(brown).max())
        brown = _moving_average(brown, 48)
        brown = _moving_average(brown, 48)

        gust = (
            0.55
            + 0.30 * np.sin(2 * np.pi * 0.11 * t + ch * 1.7)
            + 0.15 * np.sin(2 * np.pi * 0.037 * t + 2.1 + ch * 0.6)
        )
        gust = np.clip(gust, 0.15, 1.05)

        moan = (
            0.55 * np.sin(2 * np.pi * (48.0 + 1.5 * ch) * t + 0.6 * ch)
            + 0.30 * np.sin(2 * np.pi * 73.2 * t + ch * 0.9)
        )
        air = _moving_average(r.standard_normal(n), 8) * 0.25

        x = 0.10 * brown * gust + 0.035 * moan * gust + 0.012 * air * gust
        out[:, ch] = x

    peak = np.abs(out).max()
    if peak > 0:
        out *= target_peak / peak
    return out


def make_speech(
    n: int,
    sr: int,
    rng: np.random.Generator,
    f0: float = 130.0,
    syllables: int = 6,
) -> np.ndarray:
    """合成一段"模拟说话": 谐波声源 + 三个共振峰加权 + 音节包络 + 气息噪声。

    返回归一化到峰值 1 的单声道信号。没有真实语音模型, 但具备浊音的周期感、
    共振峰音色和音节起伏, 足以做剪接/补缝的信号级试验。
    """
    t = np.arange(n, dtype=np.float64) / sr

    # 基频 contour: 缓慢起伏 + 轻微漂移。
    f0_t = f0 * (
        1.0
        + 0.025 * np.sin(2 * np.pi * 1.7 * t + 1.0)
        + 0.012 * np.sin(2 * np.pi * 0.43 * t + 0.4)
    )
    phase = 2 * np.pi * np.cumsum(f0_t) / sr

    harmonics = np.arange(1, 25, dtype=np.float64)[:, None]  # (K,1)
    hf = harmonics * f0
    formant = (
        1.00 * np.exp(-((hf - 700.0) ** 2) / (2 * 120.0**2))
        + 0.70 * np.exp(-((hf - 1250.0) ** 2) / (2 * 160.0**2))
        + 0.35 * np.exp(-((hf - 2600.0) ** 2) / (2 * 260.0**2))
        + 0.12
    )
    amps = (1.0 / harmonics) * formant
    src = np.sum(amps * np.sin(harmonics * phase[None, :] + 0.3 * harmonics), axis=0)

    # 音节包络: 一串高斯脉冲, 首尾脉冲贴边, 保证选区边缘有强样本。
    env = np.zeros(n, dtype=np.float64)
    centers = np.linspace(0.05, max(0.06, n / sr - 0.05), syllables)
    centers += rng.uniform(-0.025, 0.025, syllables)
    widths = rng.uniform(0.07, 0.13, syllables)
    for c, w in zip(centers, widths):
        env += np.exp(-((t - c) / w) ** 2)
    env = np.clip(env, 0.0, 1.2) * 0.9

    breath = rng.standard_normal(n) * 0.015
    y = src * env + breath * env
    peak = np.abs(y).max()
    if peak > 0:
        y /= peak
    return y


def pick_left_cut(x: np.ndarray, lo: int, hi: int) -> int:
    """选左端切点 r0: 让 r0-1 落在窗口内最强的波形峰上 (零填跳变会很大,
    而连续波形在峰附近相邻差很小)。返回 r0 = 峰位置 + 1。"""
    p = lo + int(np.argmax(np.abs(x[lo:hi])))
    return min(p + 1, len(x) - 2)


def pick_right_cut(x: np.ndarray, lo: int, hi: int) -> int:
    """选右端切点 r1: 让 r1 本身落在窗口内最强波形峰上 (峰成为区外保留样本)。"""
    return lo + int(np.argmax(np.abs(x[lo:hi])))


def _write_json(path: Path, obj: dict) -> Path:
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return path


def generate_demo(out_dir: str | Path = "artifacts/demo") -> dict:
    """生成全部试验素材、三份规格和 manifest, 返回 manifest 字典。"""
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    master_rng = np.random.default_rng(16308)

    # ---------- 主录音: 风 + 两段说话 ----------
    wind_main = make_wind(MAIN_FRAMES, SR, np.random.default_rng(101))
    s1 = make_speech(S1_LEN, SR, np.random.default_rng(201), f0=120.0, syllables=6)
    s2 = make_speech(S2_LEN, SR, np.random.default_rng(202), f0=175.0, syllables=5)

    main = wind_main.copy()
    main[S1_PLACE:S1_PLACE + S1_LEN] += (s1 * 0.55)[:, None]
    main[S2_PLACE:S2_PLACE + S2_LEN] += (s2 * 0.55)[:, None]
    main *= 0.95 / np.abs(main).max()
    write_wav_int16(out / "wind_interview.wav", SR, main)

    # ---------- 独立底声参考 ----------
    bed_long = make_wind(SR * 2, SR, np.random.default_rng(301), target_peak=0.16)
    write_wav_int16(out / "bed_wind.wav", SR, bed_long)

    bed_short = make_wind(16000, SR, np.random.default_rng(302), target_peak=0.16)
    write_wav_int16(out / "bed_wind_short.wav", SR, bed_short)

    # ---------- 近距双替换区对照 ----------
    cg = make_wind(CG_FRAMES, SR, np.random.default_rng(401))
    cg_speech = make_speech(CG_SPEECH_LEN, SR, np.random.default_rng(402),
                            f0=140.0, syllables=8)
    cg[CG_SPEECH_PLACE:CG_SPEECH_PLACE + CG_SPEECH_LEN] += (cg_speech * 0.6)[:, None]
    cg *= 0.95 / np.abs(cg).max()
    write_wav_int16(out / "close_gap.wav", SR, cg)

    # ---------- 在边缘窗口里挑切点 ----------
    mono = main[:, 0]
    r10 = pick_left_cut(mono, 14000, 15200)
    r11 = pick_right_cut(mono, 54400, 55600)
    r20 = pick_left_cut(mono, 71200, 72400)
    r21 = pick_right_cut(mono, 107600, 108800)

    refs_main = {
        "wind_head": {"file": "wind_interview.wav", "start": 1000, "end": 11000},
        "wind_gap": {"file": "wind_interview.wav", "start": 57500, "end": 69000},
        "wind_tail": {"file": "wind_interview.wav", "start": 111500, "end": 129000},
        "bed_short": {"file": "bed_wind_short.wav", "start": 0, "end": 16000},
        "bed_long": {"file": "bed_wind.wav", "start": 0, "end": 88200},
    }

    demo_spec = {
        "source": "wind_interview.wav",
        "sample_rate": SR,
        "fade_in_ms": 20,
        "fade_out_ms": 25,
        "output": "wind_interview_filled.wav",
        "refs": refs_main,
        "regions": [
            {
                "id": "speech_1",
                "start": int(r10), "end": int(r11),
                "fade_in_ms": 22, "fade_out_ms": 34,
                "material": {"mode": "repeat_ref", "ref_id": "bed_short"},
            },
            {
                "id": "speech_2",
                "start": int(r20), "end": int(r21),
                "fade_in_ms": 18, "fade_out_ms": 26,
                "material": {
                    "mode": "concat_refs",
                    "ref_ids": ["wind_head", "wind_gap"],
                    "loop": True,
                },
            },
        ],
    }
    _write_json(out / "demo_spec.json", demo_spec)

    first_spec = {
        **demo_spec,
        "output": "wind_interview_fill_first.wav",
        "regions": [demo_spec["regions"][0]],
    }
    _write_json(out / "first_only_spec.json", first_spec)

    close_spec = {
        "source": "close_gap.wav",
        "sample_rate": SR,
        "fade_in_ms": 6,
        "fade_out_ms": 6,
        "output": "close_gap_filled.wav",
        "refs": {
            "cg_head": {"file": "close_gap.wav", "start": 1000, "end": 12000},
            "bed_long": {"file": "bed_wind.wav", "start": 0, "end": 88200},
        },
        "regions": [
            {
                "id": "gap_A",
                "start": A_START, "end": A_END,
                "material": {"mode": "repeat_ref", "ref_id": "cg_head"},
            },
            {
                "id": "gap_B",
                "start": B_START, "end": B_END,
                "material": {"mode": "repeat_ref", "ref_id": "bed_long"},
            },
        ],
    }
    _write_json(out / "close_gap_spec.json", close_spec)

    manifest = {
        "tool": "bedfill",
        "sample_rate": SR,
        "seed": 16308,
        "files": {
            "main_recording": "wind_interview.wav",
            "bed_long": "bed_wind.wav",
            "bed_short": "bed_wind_short.wav",
            "close_gap_recording": "close_gap.wav",
            "demo_spec": "demo_spec.json",
            "first_only_spec": "first_only_spec.json",
            "close_gap_spec": "close_gap_spec.json",
        },
        "main": {
            "file": "wind_interview.wav",
            "frames": MAIN_FRAMES,
            "speeches": [
                {
                    "id": "speech_1",
                    "placed_span": [S1_PLACE, S1_PLACE + S1_LEN],
                    "replace_region": [int(r10), int(r11)],
                },
                {
                    "id": "speech_2",
                    "placed_span": [S2_PLACE, S2_PLACE + S2_LEN],
                    "replace_region": [int(r20), int(r21)],
                },
            ],
            "outputs": {
                "full_filled": "wind_interview_filled.wav",
                "full_zero_baseline": "wind_interview_filled_zerofill.wav",
                "first_filled": "wind_interview_fill_first.wav",
                "first_zero_baseline": "wind_interview_fill_first_zerofill.wav",
            },
        },
        "close_gap": {
            "file": "close_gap.wav",
            "frames": CG_FRAMES,
            "regions": {
                "gap_A": [A_START, A_END],
                "gap_B": [B_START, B_END],
            },
            "protected_gap": [GAP_START, GAP_END],
            "protected_gap_samples": GAP_END - GAP_START,
            "output": "close_gap_filled.wav",
        },
    }
    _write_json(out / "manifest.json", manifest)
    return manifest
