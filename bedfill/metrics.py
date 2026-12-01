"""对比原文件的指标: 允许改动范围、实际改动游程、接缝处样本跳变。

"接缝跳变"取边界两侧相邻帧在每个声道上的绝对差 (int32 计算, 避免 int16 溢出),
并同时给出 原文件 / 补底声 / 直接填零 三个版本的数值, 便于判断补缝是否更平顺。
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np


@dataclass
class SeamJump:
    cut: int                 # 边界右侧样本帧号; 接缝在 cut-1 与 cut 之间
    max_delta: int           # 两声道最大绝对跳变
    left_channel: int
    right_channel: int

    def to_dict(self) -> dict:
        return {
            "cut_sample": self.cut,
            "max_abs_delta": self.max_delta,
            "left_channel_delta": self.left_channel,
            "right_channel_delta": self.right_channel,
        }


def seam_jump(x: np.ndarray, cut: int) -> SeamJump:
    """计算 ``x[cut-1] -> x[cut]`` 这一对相邻帧的跳变 (cut 必须在 [1, N-1])。"""
    a = x[cut - 1].astype(np.int32)
    b = x[cut].astype(np.int32)
    d = np.abs(b - a)
    return SeamJump(
        cut=int(cut),
        max_delta=int(d.max()),
        left_channel=int(d[0]),
        right_channel=int(d[1]),
    )


def changed_runs(
    filled: np.ndarray, original: np.ndarray
) -> list[dict[str, int]]:
    """返回所有"任一声道样本发生变化"的连续帧游程 [start, end)。"""
    if filled.shape != original.shape:
        raise ValueError("filled 与 original 形状不一致")
    mask = np.any(filled != original, axis=1)
    idx = np.flatnonzero(mask)
    runs: list[dict[str, int]] = []
    if idx.size == 0:
        return runs
    start = prev = int(idx[0])
    for i in idx[1:]:
        i = int(i)
        if i == prev + 1:
            prev = i
            continue
        runs.append({"start": start, "end": prev + 1})
        start = prev = i
    runs.append({"start": start, "end": prev + 1})
    return runs


def runs_within_allowed(runs: list[dict[str, int]], allowed: list[tuple[int, int]]) -> bool:
    """每个实际改动游程都必须完整落在某个声明替换区内。"""
    for run in runs:
        ok = any(a <= run["start"] and run["end"] <= b for a, b in allowed)
        if not ok:
            return False
    return True


def max_abs_sample_diff(filled: np.ndarray, original: np.ndarray) -> int:
    return int(np.abs(filled.astype(np.int32) - original.astype(np.int32)).max())
