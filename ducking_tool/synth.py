"""程序生成测试音块（无需任何外部素材即可走完整流程，对应需求 6）。

三组素材：
- voice_intermittent：断续旁白。多个带包络的“音节”音块，音节内还有
  强弱起伏，块与块之间留短/长两种静音，模拟“讲一句停一下”。
- music_continuous：背景音乐。持续和声 + 缓慢颤音，覆盖全程且长度
  与旁白不同，用于验证“谁长跟谁、缺位补静音”的留白规则。
- long_pause：较长停顿的旁白变体，中间有一段 2.5s 长静音，专门
  验证停顿期间音乐不会立刻蹿起来。

另提供 generate_set()：一次性写出一组 WAV 到指定目录（不覆盖已有文件）。
"""

from __future__ import annotations

import os

import numpy as np

from .audio_io import write_wav

SR = 24000


def _tone(freq: float, n: int, sr: int, phase: float = 0.0) -> np.ndarray:
    t = np.arange(n, dtype=np.float64) / sr
    return np.sin(2 * np.pi * freq * t + phase)


def _apply_fade(x: np.ndarray, fade: int) -> np.ndarray:
    if fade <= 0:
        return x
    fade = min(fade, x.shape[0] // 2)
    env = np.ones(x.shape[0], dtype=np.float64)
    env[:fade] = np.linspace(0.0, 1.0, fade)
    env[-fade:] = np.linspace(1.0, 0.0, fade)
    return x * env


def make_voice_intermittent(sr: int = SR) -> np.ndarray:
    """断续旁白：6 个语音块，块间交替短停顿(0.3s)与长停顿(1.2s)。"""
    blocks = [
        (0.9, 0.30),   # (语音时长, 之后静音时长)
        (0.7, 1.20),
        (1.1, 0.30),
        (0.5, 1.20),
        (0.8, 0.30),
        (1.0, 0.00),
    ]
    parts: list[np.ndarray] = []
    for k, (dur, gap) in enumerate(blocks):
        n = int(dur * sr)
        # 基频在 140~220Hz 间变化，模拟不同句子；加二次谐波增加能量
        f0 = 140.0 + 16.0 * k
        sig = 0.7 * _tone(f0, n, sr) + 0.25 * _tone(f0 * 2, n, sr)
        # 音节内的起伏（4Hz 调制），制造轻声片段供灵敏度对照
        mod = 0.55 + 0.45 * np.sin(
            2 * np.pi * 4.0 * np.arange(n) / sr + k)
        sig = sig * mod
        sig = _apply_fade(sig, int(0.02 * sr))
        parts.append(sig.astype(np.float32))
        if gap > 0:
            parts.append(np.zeros(int(gap * sr), dtype=np.float32))
    return np.concatenate(parts)[:, None].astype(np.float32)


def make_long_pause(sr: int = SR) -> np.ndarray:
    """旁白变体：两块语音，中间夹 2.5s 长停顿。"""
    a = _apply_fade(
        0.8 * _tone(170.0, int(1.2 * sr), sr)
        + 0.2 * _tone(340.0, int(1.2 * sr), sr),
        int(0.02 * sr),
    )
    pause = np.zeros(int(2.5 * sr), dtype=np.float64)
    b = _apply_fade(
        0.8 * _tone(195.0, int(1.0 * sr), sr)
        + 0.2 * _tone(390.0, int(1.0 * sr), sr),
        int(0.02 * sr),
    )
    return np.concatenate([a, pause, b]).astype(np.float32)[:, None]


def make_music(sr: int = SR, duration: float = 12.0) -> np.ndarray:
    """持续背景音乐：三音和声 + 0.3Hz 音量起伏，首尾淡入淡出。"""
    n = int(duration * sr)
    t = np.arange(n, dtype=np.float64) / sr
    chord = (
        _tone(220.0, n, sr)
        + _tone(277.18, n, sr)
        + _tone(329.63, n, sr)
    ) / 3.0
    vibrato = 0.85 + 0.15 * np.sin(2 * np.pi * 0.3 * t)
    sig = 0.5 * chord * vibrato
    sig = _apply_fade(sig, int(0.15 * sr))
    return sig.astype(np.float32)[:, None]


def generate_set(out_dir: str, sr: int = SR) -> dict[str, str]:
    """生成一组测试音块 WAV。已存在的文件自动换名，绝不覆盖。

    返回 {角色: 实际写出路径}。
    """
    os.makedirs(out_dir, exist_ok=True)
    blocks = {
        "voice_intermittent": make_voice_intermittent(sr),
        "long_pause": make_long_pause(sr),
        "music": make_music(sr),
    }
    paths: dict[str, str] = {}
    for name, samples in blocks.items():
        target = os.path.join(out_dir, f"{name}.wav")
        actual = write_wav(samples, sr, target, overwrite="rename")
        paths[name] = actual
    return paths
