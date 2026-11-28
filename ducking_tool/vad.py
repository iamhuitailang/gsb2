"""基于帧能量的旁白段检测（VAD）。

流程：分帧 -> 每帧 RMS(dBFS) -> 自适应阈值（灵敏度映射到分位/偏移）
-> 有声/静音掩码 -> 按断句间隔合并相邻语音 -> 过滤过短片段。

灵敏度（sensitivity, 0..100）：
  值越高越容易把轻声判成语音。实现为“噪声本底估计 + 偏移”，
  偏移随灵敏度从 18dB 收窄到 3dB，并与高分位混合，避免纯静音时误判。

断句间隔（gap_ms）：
  两个语音段之间的静音短于该值时合并为一段——这决定了讲解短暂停顿时
  音乐不会被放出来（配合 envelope 的恢复时长进一步平滑）。
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .audio_io import downmix_mono, rms_db

FRAME_MS = 20.0
HOP_MS = 10.0
MIN_SPEECH_MS = 60.0


@dataclass
class VadParams:
    sensitivity: float = 60.0   # 0..100
    gap_ms: float = 250.0       # 断句合并间隔

    def clamp(self) -> "VadParams":
        return VadParams(
            sensitivity=float(np.clip(self.sensitivity, 0.0, 100.0)),
            gap_ms=float(max(0.0, self.gap_ms)),
        )


@dataclass
class VadResult:
    segments: list[tuple[float, float]]  # (start_s, end_s)
    frame_times: list[float]              # 每帧中心时间
    frame_db: list[float]                 # 每帧 RMS dBFS
    threshold_db: float
    noise_floor_db: float


def _frame_rms_db(mono: np.ndarray, sr: int,
                  frame: int, hop: int) -> tuple[np.ndarray, np.ndarray]:
    n = mono.shape[0]
    if n < frame:
        frame = max(1, n)
        hop = frame
    starts = np.arange(0, max(1, n - frame + 1), hop)
    db = np.empty(starts.shape[0], dtype=np.float64)
    times = np.empty(starts.shape[0], dtype=np.float64)
    for i, s in enumerate(starts):
        chunk = mono[s:s + frame]
        db[i] = rms_db(chunk[None, :])
        times[i] = (s + frame / 2.0) / sr
    return db, times


def detect_voice(samples: np.ndarray, sr: int,
                 params: VadParams) -> VadResult:
    """返回旁白时间段及逐帧能量（UI 用逐帧数据叠加原音做对照）。"""
    p = params.clamp()
    mono = downmix_mono(samples)
    frame = max(1, int(round(FRAME_MS / 1000.0 * sr)))
    hop = max(1, int(round(HOP_MS / 1000.0 * sr)))
    db, times = _frame_rms_db(mono, sr, frame, hop)

    if db.shape[0] == 0:
        return VadResult([], [], [], -120.0, -120.0)

    # 噪声本底：低 20% 分位（静音帧代表），避免被语音拉高
    noise = float(np.quantile(db, 0.2))
    # 灵敏度 0..100 -> 阈值偏移 18dB..3dB
    offset_db = 18.0 - (p.sensitivity / 100.0) * 15.0
    adaptive = noise + offset_db
    # 与全局 75% 分位混合：纯静音材料不会因为噪声估计过低而整段误判
    q75 = float(np.quantile(db, 0.75))
    threshold = min(adaptive, q75 - 2.0)
    threshold = max(threshold, noise + 3.0)

    voiced = db >= threshold
    # 转成原始片段，再按 gap 合并
    raw: list[tuple[float, float]] = []
    i = 0
    while i < voiced.shape[0]:
        if not voiced[i]:
            i += 1
            continue
        j = i
        while j + 1 < voiced.shape[0] and voiced[j + 1]:
            j += 1
        # 用帧覆盖范围换算时间（帧宽 frame，中心 times）
        start = max(0.0, float(times[i]) - frame / (2 * sr))
        end = min(mono.shape[0] / sr, float(times[j]) + frame / (2 * sr))
        raw.append((start, end))
        i = j + 1

    merged = _merge_gaps(raw, p.gap_ms / 1000.0)
    min_len = MIN_SPEECH_MS / 1000.0
    merged = [seg for seg in merged if seg[1] - seg[0] >= min_len]

    return VadResult(
        segments=merged,
        frame_times=[float(x) for x in times],
        frame_db=[float(x) for x in db],
        threshold_db=float(threshold),
        noise_floor_db=noise,
    )


def _merge_gaps(segs: list[tuple[float, float]],
                gap_s: float) -> list[tuple[float, float]]:
    if not segs:
        return []
    out = [list(segs[0])]
    for s, e in segs[1:]:
        if s - out[-1][1] <= gap_s:
            out[-1][1] = max(out[-1][1], e)
        else:
            out.append([s, e])
    return [(s, e) for s, e in out]
