"""背景音增益包络。

设计要点（对应需求 3、4）：

1. 所有增益在 dB 域计算、线性渐变，最后统一转幅度系数，
   避免直接乘 0/1 产生的开关爆音。
2. 每个旁白段先按“提前量 lead_in / 恢复时长 release”扩成作用区间，
   相邻作用区间互相重叠时合并成一组：组内保持压低、组间才恢复，
   因此讲解短暂停顿时音乐不会立刻蹿回来，过渡也天然连续。
3. 人工区域只影响自身时间范围：
   - keep（保留音乐）：最高优先级，区间内强制 0dB；
   - duck（强制压低）：与自动结果取更低者。
   人工区域边界统一带 50ms 缓动，避免手工操作引入爆音。
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

MANUAL_RAMP_S = 0.05


@dataclass
class DuckParams:
    duck_db: float = -18.0      # 压低幅度（负数 dB）
    lead_in_s: float = 0.25     # 提前量
    release_s: float = 0.8      # 恢复时长

    def clamp(self) -> "DuckParams":
        return DuckParams(
            duck_db=float(np.clip(self.duck_db, -60.0, -0.1)),
            lead_in_s=float(np.clip(self.lead_in_s, 0.0, 30.0)),
            release_s=float(np.clip(self.release_s, 0.0, 30.0)),
        )


@dataclass
class ManualRegion:
    start: float
    end: float
    kind: str  # "keep" 保留音乐 / "duck" 强制压低
    note: str = ""

    def __post_init__(self) -> None:
        if self.kind not in ("keep", "duck"):
            raise ValueError(f"unknown manual kind: {self.kind}")
        if self.end <= self.start:
            raise ValueError("manual region: end 必须大于 start")


@dataclass
class EnvelopeResult:
    gain_db: np.ndarray          # (n,) dB
    gain_amp: np.ndarray         # (n,1) 幅度系数
    auto_groups: list[tuple[float, float]] = field(default_factory=list)
    manual: list[ManualRegion] = field(default_factory=list)


def _ramp_indices(n: int, i0: int, i1: int,
                  v0: float, v1: float) -> tuple[np.ndarray, np.ndarray]:
    if i1 <= i0:
        return np.empty(0, dtype=np.int64), np.empty(0, dtype=np.float64)
    idx = np.arange(i0, i1)
    vals = np.linspace(v0, v1, i1 - i0, endpoint=False)
    return idx, vals


def _merge_intervals(iv: list[tuple[float, float]]) -> list[tuple[float, float]]:
    if not iv:
        return []
    iv = sorted(iv)
    out = [list(iv[0])]
    for s, e in iv[1:]:
        if s <= out[-1][1]:
            out[-1][1] = max(out[-1][1], e)
        else:
            out.append([s, e])
    return [(a, b) for a, b in out]


def build_envelope(n_samples: int, sr: int,
                   voice_segments: list[tuple[float, float]],
                   params: DuckParams,
                   manual: list[ManualRegion] | None = None) -> EnvelopeResult:
    """生成逐采样增益包络。voice_segments 为 VAD 得到的 (start, end) 秒。"""
    p = params.clamp()
    manual = list(manual or [])
    gain = np.zeros(n_samples, dtype=np.float64)  # 单位 dB，0 = 不处理

    # ---- 1. 自动段：按 lead_in/release 扩区间后合并为组 ----
    expanded = [
        (max(0.0, s - p.lead_in_s), e + p.release_s)
        for s, e in voice_segments
    ]
    groups = _merge_intervals(expanded)

    # 组内需要原始语音的首尾，决定斜坡落点
    for ga, gb in groups:
        # 该组覆盖到的原始语音段
        inside = [(s, e) for s, e in voice_segments
                  if e + p.release_s >= ga and s - p.lead_in_s <= gb]
        if not inside:
            continue
        s_first = min(s for s, _ in inside)
        e_last = max(e for _, e in inside)

        i_a = int(round(ga * sr))
        i_s = int(round(s_first * sr))
        i_e = int(round(e_last * sr))
        i_b = int(round(gb * sr))
        i_a, i_s = max(0, i_a), min(n_samples, max(i_a, i_s))
        i_e = min(n_samples, max(i_s, i_e))
        i_b = min(n_samples, max(i_e, i_b))

        idx, vals = _ramp_indices(n_samples, i_a, i_s, 0.0, p.duck_db)
        gain[idx] = vals
        gain[i_s:i_e] = p.duck_db
        idx, vals = _ramp_indices(n_samples, i_e, i_b, p.duck_db, 0.0)
        gain[idx] = vals

    auto_groups = groups

    # ---- 2. 人工强制压低：与自动结果取更低 ----
    for reg in manual:
        if reg.kind != "duck":
            continue
        i_a = max(0, int(round(reg.start * sr)))
        i_b = min(n_samples, int(round(reg.end * sr)))
        r = max(1, int(MANUAL_RAMP_S * sr))
        i0, i1 = max(0, i_a - r), min(n_samples, i_b + r)
        env = np.full(i1 - i0, p.duck_db, dtype=np.float64)
        edge_l = min(r, i_b - i_a)
        env[:edge_l] = np.linspace(0.0, p.duck_db, edge_l)
        edge_r = min(r, i_b - i_a)
        env[len(env) - edge_r:] = np.linspace(
            p.duck_db, 0.0, edge_r)
        gain[i0:i1] = np.minimum(gain[i0:i1], env)

    # ---- 3. 人工保留音乐：最高优先级，区间内回到 0dB ----
    for reg in manual:
        if reg.kind != "keep":
            continue
        i_a = max(0, int(round(reg.start * sr)))
        i_b = min(n_samples, int(round(reg.end * sr)))
        if i_b <= i_a:
            continue
        r = max(1, int(MANUAL_RAMP_S * sr))
        i0, i1 = max(0, i_a - r), min(n_samples, i_b + r)
        keep_env = np.full(i1 - i0, 0.0, dtype=np.float64)
        edge_l = min(r, i_b - i_a)
        keep_env[:edge_l] = np.linspace(p.duck_db, 0.0, edge_l)
        edge_r = min(r, i_b - i_a)
        keep_env[len(keep_env) - edge_r:] = np.linspace(
            0.0, p.duck_db, edge_r)
        gain[i0:i1] = np.maximum(gain[i0:i1], keep_env)

    gain = np.clip(gain, p.duck_db, 0.0)
    amp = np.power(10.0, gain / 20.0).astype(np.float32)[:, None]
    return EnvelopeResult(
        gain_db=gain,
        gain_amp=amp,
        auto_groups=auto_groups,
        manual=manual,
    )
