"""时间轴与混音渲染（预览 / 导出的唯一入口）。

时间轴规则（对应需求 5）：
- 时间轴起点固定为 0；两条轨道各自带 start 偏移（默认都为 0）。
- 输出时长 = max(旁白结束, 音乐结束)，音乐先结束则尾部保留旁白+静音，
  音乐晚于旁白开始则开头保留音乐+静音（反之同理），即“谁长跟谁、缺位补静音”。
- 预览接口与导出接口调用同一个 render_mix()，写出的 WAV 字节一致，
  从机制上消除“预览一个样、导出另一个样”。

输出电平：混音后若超过 -1dBFS 则按峰值等比衰减并给出提示，避免硬削波。
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .audio_io import Audio, peak_db
from .envelope import DuckParams, EnvelopeResult, ManualRegion, build_envelope
from .vad import VadParams, detect_voice


@dataclass
class Track:
    audio: Audio
    start: float = 0.0          # 在时间轴上的起点（秒）
    gain_db: float = 0.0        # 轨道整体音量（dB）


@dataclass
class Session:
    voice: Track | None = None
    music: Track | None = None
    vad_params: VadParams | None = None
    duck_params: DuckParams | None = None
    manual: list[ManualRegion] | None = None

    def effective(self) -> tuple[VadParams, DuckParams, list[ManualRegion]]:
        return (
            self.vad_params or VadParams(),
            self.duck_params or DuckParams(),
            list(self.manual or []),
        )


@dataclass
class RenderResult:
    mix: np.ndarray             # (n, channels) float32
    sr: int
    duration: float
    envelope: EnvelopeResult
    voice_segments: list[tuple[float, float]]
    vad_threshold_db: float
    noise_floor_db: float
    headroom_gain_db: float     # 为防削波额外施加的整体衰减
    clipped: bool


def _place(track: Track, n: int, sr: int) -> np.ndarray:
    """把轨道放到长度 n 的时间轴上，缺位为静音；返回 (n, ch)。"""
    ch = track.audio.channels
    out = np.zeros((n, ch), dtype=np.float32)
    i0 = int(round(track.start * sr))
    m = track.audio.samples.shape[0]
    if i0 >= n:
        return out
    take = min(m, n - i0)
    if track.gain_db:
        g = np.float32(10.0 ** (track.gain_db / 20.0))
        out[i0:i0 + take] = track.audio.samples[:take] * g
    else:
        out[i0:i0 + take] = track.audio.samples[:take]
    return out


def _match_channels(x: np.ndarray, ch: int) -> np.ndarray:
    if x.shape[1] == ch:
        return x
    if x.shape[1] == 1:
        return np.repeat(x, ch, axis=1)
    if ch == 1:
        return np.mean(x, axis=1, keepdims=True).astype(np.float32)
    # 通道数不一致时，按需要重复/截断
    idx = (np.arange(ch) % x.shape[1]).astype(np.int64)
    return x[:, idx]


def render_mix(session: Session) -> RenderResult:
    """根据会话参数完成 VAD -> 包络 -> 混音。预览与导出共用此函数。"""
    if session.voice is None or session.music is None:
        raise ValueError("需要同时载入旁白和背景音")
    vad_p, duck_p, manual = session.effective()
    voice_a, music_a = session.voice.audio, session.music.audio
    sr = voice_a.sr
    if music_a.sr != sr:
        raise ValueError("两条轨道采样率不一致，请先在载入端统一重采样")

    voice_end = session.voice.start + voice_a.duration
    music_end = session.music.start + music_a.duration
    duration = max(voice_end, music_end)
    n = int(round(duration * sr))
    ch = max(voice_a.channels, music_a.channels)

    # 1) VAD 在旁白自身时间轴上检测，再平移到主时间轴
    vad = detect_voice(voice_a.samples, sr, vad_p)
    offset = session.voice.start
    segments = [(s + offset, e + offset) for s, e in vad.segments]

    # 2) 包络按主时间轴全长生成（音乐范围之外增益保持 0dB，不影响旁白）
    env = build_envelope(n, sr, segments, duck_p, manual)

    # 3) 摆放轨道、统一通道、对音乐施加包络后混合
    voice_placed = _match_channels(_place(session.voice, n, sr), ch)
    music_placed = _match_channels(_place(session.music, n, sr), ch)
    music_ducked = music_placed * env.gain_amp
    mix = voice_placed + music_ducked

    # 4) 峰值保护：超过 -1dBFS 整体等比衰减（不做硬削波）
    peak = peak_db(mix)
    headroom = 0.0
    if peak > -1.0:
        headroom = -1.0 - peak
        mix *= np.float32(10.0 ** (headroom / 20.0))

    return RenderResult(
        mix=mix.astype(np.float32),
        sr=sr,
        duration=n / sr,
        envelope=env,
        voice_segments=segments,
        vad_threshold_db=vad.threshold_db,
        noise_floor_db=vad.noise_floor_db,
        headroom_gain_db=headroom,
        clipped=bool(peak > -1.0),
    )
