"""可选的波形对比图 (matplotlib 可用时生成, 不可用则静默跳过)。

- ``write_comparison_png``: 总览 + 每个替换区放大, 叠加原文件/补底声/零填;
- ``write_gap_zoom_png``: 近距对照中间几十个未选样本的逐样本叠加图
  (两条曲线完全重合即逐样本一致)。
"""
from __future__ import annotations

from pathlib import Path

import numpy as np

from .filler import FillOutcome


def _setup_matplotlib():
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
        return plt
    except Exception:
        return None


def _mono(x: np.ndarray) -> np.ndarray:
    return x.astype(np.float64).mean(axis=1) / 32768.0


def write_comparison_png(path: str | Path, outcome: FillOutcome,
                         margin_samples: int = 4410) -> Path | None:
    plt = _setup_matplotlib()
    if plt is None:
        return None
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)

    sr = outcome.sample_rate
    n_regions = len(outcome.plans)
    fig, axes = plt.subplots(n_regions + 1, 1,
                             figsize=(12, 2.6 * (n_regions + 1)),
                             dpi=110, squeeze=False)
    ax_over = axes[0][0]
    t_all = np.arange(outcome.original.shape[0]) / sr
    ax_over.plot(t_all, _mono(outcome.original), color="#9aa0a6",
                 lw=0.5, label="original")
    ax_over.plot(t_all, _mono(outcome.filled), color="#1a73e8",
                 lw=0.5, alpha=0.8, label="filled (bed)")
    for p in outcome.plans:
        r = p.region
        ax_over.axvspan(r.start / sr, r.end / sr, color="#34a853", alpha=0.18)
        ax_over.axvline(r.start / sr, color="#188038", lw=0.8, ls="--")
        ax_over.axvline(r.end / sr, color="#188038", lw=0.8, ls="--")
        ax_over.text((r.start + r.end) / 2 / sr, 0.92, r.id,
                     ha="center", va="top", fontsize=8, color="#188038")
    ax_over.set_title("Overview: gray=original, blue=filled, green shade=allowed replace ranges")
    ax_over.set_ylabel("amplitude")
    ax_over.legend(loc="upper right", fontsize=8, ncol=3)
    ax_over.set_xlim(0, outcome.original.shape[0] / sr)

    for i, p in enumerate(outcome.plans, start=1):
        ax = axes[i][0]
        r = p.region
        lo = max(0, r.start - margin_samples)
        hi = min(outcome.original.shape[0], r.end + margin_samples)
        idx = np.arange(lo, hi)
        t = idx / sr
        ax.plot(t, _mono(outcome.original[lo:hi]), color="#9aa0a6",
                lw=0.9, label="original")
        ax.plot(t, _mono(outcome.filled[lo:hi]), color="#1a73e8",
                lw=0.9, alpha=0.9, label="filled")
        ax.plot(t, _mono(outcome.zero_baseline[lo:hi]), color="#ea4335",
                lw=0.7, ls=":", alpha=0.8, label="zero-fill")
        ax.axvspan(r.start / sr, r.end / sr, color="#34a853", alpha=0.12)
        ax.axvline(r.start / sr, color="#188038", lw=1.0, ls="--")
        ax.axvline(r.end / sr, color="#188038", lw=1.0, ls="--")
        seam_txt = []
        for s in outcome.diff["regions"][i - 1]["seams"]:
            seam_txt.append(
                f"{s['side']} jump: orig={s['original']['max_abs_delta']} "
                f"filled={s['filled_bed']['max_abs_delta']} "
                f"zero={s['zero_fill']['max_abs_delta']}"
            )
        ax.set_title(f"{r.id} [{r.start}, {r.end})  " + "  |  ".join(seam_txt),
                     fontsize=9)
        ax.set_ylabel("amplitude")
        ax.legend(loc="upper right", fontsize=7, ncol=3)

    for ax_row in axes:
        ax_row[0].set_xlabel("time (s)")
    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)
    return path


def write_gap_zoom_png(path: str | Path, original: np.ndarray, filled: np.ndarray,
                       gap_start: int, gap_end: int, sr: int = 44100) -> Path | None:
    """把保护间隔的每一帧画成marker: 原文件与补后必须完全重合。"""
    plt = _setup_matplotlib()
    if plt is None:
        return None
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)

    idx = np.arange(gap_start, gap_end)
    fig, axes = plt.subplots(2, 1, figsize=(11, 5), dpi=120, sharex=True)
    for ch, name, color in ((0, "Left", "#1a73e8"), (1, "Right", "#e8710a")):
        ax = axes[ch]
        ax.plot(idx, original[gap_start:gap_end, ch], "o-",
                color="#9aa0a6", ms=5, lw=1, label="original")
        ax.plot(idx, filled[gap_start:gap_end, ch], "x--",
                color=color, ms=7, lw=1, label="filled")
        diff = np.abs(
            original[gap_start:gap_end, ch].astype(np.int32)
            - filled[gap_start:gap_end, ch].astype(np.int32)
        ).max()
        ax.set_title(f"{name} channel — {gap_end - gap_start} protected frames, "
                     f"max abs sample diff = {diff}")
        ax.set_ylabel("int16 sample")
        ax.legend(fontsize=8)
        ax.grid(alpha=0.3)
    axes[1].set_xlabel("frame index (position in output wav, unchanged)")
    fig.suptitle("Close-gap control: unselected samples between two replace regions "
                 "must be identical sample-by-sample")
    fig.tight_layout()
    fig.savefig(path)
    plt.close(fig)
    return path
