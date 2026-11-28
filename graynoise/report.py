"""结果导出: 采样框总览图、噪声曲线图、偏差图与 CSV 明细表。

配色取 dataviz 参考调色板的前两个分类槽(蓝/橙), 两组扫描各自固定一色,
不随排序变化; 不可信点用中性灰 + 叉号, 不占用分类色。
"""

from __future__ import annotations

import csv
from pathlib import Path

import matplotlib

matplotlib.use("Agg")  # 本机无显示环境也能出图
import matplotlib.font_manager as fm
import matplotlib.pyplot as plt
import numpy as np
from matplotlib.patches import Rectangle

from .config import AnalysisConfig
from .stats import PatchSummary

# ---- 图表样式(对应 dataviz 参考调色板, light surface) ----
SERIES_COLORS = ["#2a78d6", "#eb6834", "#1baf7a", "#6250d6"]
UNTRUSTED_COLOR = "#898781"
SURFACE = "#fcfcfb"
GRID = "#e1e0d9"
INK = "#0b0b0b"
INK_MUTED = "#52514e"
STATUS_WARN = "#d03b3b"
STATUS_OK = "#0ca30c"


def _setup_chinese_font() -> None:
    """挑选系统里可用的中文字体, 找不到时退回默认(标签用英文兜底)。"""
    candidates = [
        "PingFang SC", "Hiragino Sans GB", "Heiti SC",
        "STHeiti", "Songti SC", "Arial Unicode MS",
    ]
    installed = {f.name for f in fm.fontManager.ttflist}
    for name in candidates:
        if name in installed:
            plt.rcParams["font.sans-serif"] = [name] + plt.rcParams["font.sans-serif"]
            break
    plt.rcParams["axes.unicode_minus"] = False


_setup_chinese_font()
plt.rcParams.update({
    "figure.facecolor": SURFACE,
    "axes.facecolor": SURFACE,
    "axes.edgecolor": "#c3c2b7",
    "axes.labelcolor": INK,
    "axes.titlecolor": INK,
    "xtick.color": INK_MUTED,
    "ytick.color": INK_MUTED,
    "grid.color": GRID,
    "grid.linewidth": 0.8,
    "font.size": 10,
})


def write_csv(path: Path, rows: list[dict]) -> None:
    if not rows:
        path.write_text("", encoding="utf-8")
        return
    keys = list(rows[0].keys())
    with open(path, "w", newline="", encoding="utf-8-sig") as f:
        writer = csv.DictWriter(f, fieldnames=keys)
        writer.writeheader()
        writer.writerows(rows)


def _series_color(index: int) -> str:
    return SERIES_COLORS[index % len(SERIES_COLORS)]


# ---------------------------------------------------------------- 采样框总览

def write_overview_figure(path: Path, config: AnalysisConfig, group_results: dict) -> None:
    """每组取首帧, 画上采样框; 红框=该块存在不可信记录, 并标注位移帧。"""
    n = len(group_results)
    fig, axes = plt.subplots(1, n, figsize=(7.0 * n, 5.2), squeeze=False)
    for ax, (gi, (name, result)) in zip(axes[0], enumerate(group_results.items())):
        first = result["frames"][0].data
        color = _series_color(gi)
        ax.imshow(first, cmap="gray", interpolation="nearest")
        ax.set_title(f"{name} — 首帧采样框", fontsize=12)

        bad_patches = {s.patch for s in result["summaries"] if not s.trusted}
        flagged_patch_frames: dict[str, set] = {}
        for s in result["summaries"]:
            if s.reasons:
                flagged_patch_frames[s.patch] = {
                    rsn.split(":")[0] for rsn in s.reasons
                }

        for patch in config.patches:
            bad = patch.name in bad_patches
            rect = Rectangle(
                (patch.x0, patch.y0), patch.x1 - patch.x0, patch.y1 - patch.y0,
                fill=False, linewidth=1.6,
                edgecolor=STATUS_WARN if bad else color,
                linestyle="-" if bad else "-",
            )
            ax.add_patch(rect)
            ax.text(
                patch.x0, max(patch.y0 - 4, 10), patch.name,
                color=STATUS_WARN if bad else color, fontsize=8,
                ha="left", va="bottom",
            )

        shifted = [
            r["frame"] for r in result["shift_report"]["records"]
            if r["shift_flag"]
        ]
        caption = "质检: 全部采样框可信" if not bad_patches and not shifted else (
            f"红框=不可信块 {sorted(bad_patches) or '无'}; "
            f"位移帧 {shifted or '无'}"
        )
        ax.set_xlabel(caption, color=STATUS_WARN if (bad_patches or shifted) else INK_MUTED)
        ax.set_xticks([])
        ax.set_yticks([])
    fig.tight_layout()
    fig.savefig(path, dpi=150)
    plt.close(fig)


# ---------------------------------------------------------------- 噪声曲线

def _fit_curve_x(fit, summaries: list[PatchSummary]) -> np.ndarray:
    trusted = [s for s in summaries if s.trusted and s.n_frames >= 2]
    lo = min(s.mean_level for s in trusted)
    hi = max(s.mean_level for s in trusted)
    return np.linspace(lo, hi, 80)


def write_noise_figure(path: Path, group_results: dict) -> None:
    """上图: 方差-亮度(拟合所在空间); 下图: 标准差-亮度(读数同量纲)。"""
    fig, (ax_var, ax_std) = plt.subplots(2, 1, figsize=(9.5, 9.0), sharex=True)

    for gi, (name, result) in enumerate(group_results.items()):
        color = _series_color(gi)
        summaries: list[PatchSummary] = result["summaries"]
        fit = result["fit"]
        trusted = [s for s in summaries if s.trusted and s.n_frames >= 2]
        untrusted = [s for s in summaries if not (s.trusted and s.n_frames >= 2)]

        x = np.array([s.mean_level for s in trusted])
        total_std = np.array([s.total_std for s in trusted])
        temp_std = np.array([s.temporal_std for s in trusted])
        spat_std = np.array([s.spatial_std for s in trusted])

        # 上图: 空间残差方差散点 + 拟合线(拟合即在此空间), 暗部底噪用水平虚线标出
        ax_var.scatter(x, spat_std ** 2, s=46, color=color,
                       label=f"{name} 空间残差方差(拟合)")
        # 综合方差只作对照(含帧间项, 不参与拟合)
        ax_var.scatter(x, total_std ** 2, s=24, color=color, marker="^",
                       alpha=0.4, label=f"{name} 综合方差(对照)")
        if untrusted:
            ux = [s.mean_level for s in untrusted if not np.isnan(s.mean_level)]
            uy = [s.spatial_std ** 2 for s in untrusted if not np.isnan(s.spatial_std)]
            if ux:
                ax_var.scatter(ux, uy, s=64, facecolors="none",
                               color=UNTRUSTED_COLOR, marker="x",
                               linewidths=1.6, label="不可信/排除点")
        if fit is not None:
            xs = _fit_curve_x(fit, summaries)
            ys = fit.floor_var + fit.slope * xs
            ax_var.plot(xs, ys, color=color, linewidth=2,
                        label=f"{name} 拟合 σ²={fit.floor_var:.0f}+{fit.slope:.4f}μ")
            ax_var.axhline(fit.floor_var, color=color, linewidth=1.0,
                           linestyle="--", alpha=0.6)

        # 下图: 标准差空间, 区分帧间波动与空间颗粒两个分量
        ax_std.scatter(x, total_std, s=42, color=color, label=f"{name} 综合 σ")
        ax_std.scatter(x, temp_std, s=30, color=color, marker="^", alpha=0.8,
                       label=f"{name} 帧间波动")
        ax_std.scatter(x, spat_std, s=30, color=color, marker="s", alpha=0.6,
                       label=f"{name} 空间颗粒(去底色)")
        if fit is not None:
            xs = _fit_curve_x(fit, summaries)
            ax_std.plot(xs, np.sqrt(np.maximum(fit.floor_var + fit.slope * xs, 0)),
                        color=color, linewidth=2)
            ax_std.axhline(fit.floor_std, color=color, linewidth=1.0,
                           linestyle="--", alpha=0.6)

    # 去重图例(综合方差对照等标记每两个组会产生同名项)
    for ax in (ax_var, ax_std):
        handles, labels = ax.get_legend_handles_labels()
        seen: dict[str, object] = {}
        for h, lab in zip(handles, labels):
            if lab != "_nolegend_":
                seen.setdefault(lab, h)
        ax.legend(seen.values(), seen.keys(), fontsize=8, framealpha=0.92,
                  ncol=2, loc="upper left")
        ax.grid(True, axis="both", alpha=0.7)
    ax_var.set_ylabel("方差 σ² (灰度级²)")
    ax_std.set_ylabel("标准差 σ (灰度级)")
    ax_std.set_xlabel("平均亮度 μ (灰度级)")
    ax_var.set_title("噪声-亮度关系: 截距=暗部底噪, 斜率=随亮度增长的波动", fontsize=12)
    fig.tight_layout()
    fig.savefig(path, dpi=150)
    plt.close(fig)


# ---------------------------------------------------------------- 偏差图

def write_deviation_figure(path: Path, config: AnalysisConfig, group_results: dict) -> None:
    """各灰块相对标称值的偏差(柱)与样本数(次轴标记)。无标称值时只画样本数。"""
    has_nominal = any(p.nominal is not None for p in config.patches)
    fig, ax = plt.subplots(figsize=(10.0, 5.2))
    patch_names = [p.name for p in config.patches]
    x = np.arange(len(patch_names))
    width = 0.38

    for gi, (name, result) in enumerate(group_results.items()):
        color = _series_color(gi)
        summaries = {s.patch: s for s in result["summaries"]}
        ordered = [summaries[p] for p in patch_names]
        if has_nominal:
            devs = [s.mean_dev_pct if s.trusted else np.nan for s in ordered]
            offsets = (gi - 0.5) * width
            bars = ax.bar(x + offsets, devs, width=width, color=color,
                          label=name, alpha=0.9)
            for rect, s in zip(bars, ordered):
                if not s.trusted:
                    rect.set_edgecolor(STATUS_WARN)
                    rect.set_hatch("xx")
                    rect.set_alpha(0.35)
        # 样本数用独立右轴(独立量纲, 不与偏差共用 y 尺度);
        # n=0 的不可信块不连线, 避免折线跌进柱状区
        ax2 = ax.twinx() if gi == 0 else ax2
        nframes = [s.n_frames if s.n_frames > 0 else np.nan for s in ordered]
        ax2.plot(x, nframes, marker="o", markersize=6, linewidth=1.6,
                 color=color, linestyle="--", alpha=0.9,
                 label=f"{name} 有效帧数 n")

    ax.set_xticks(x)
    ax.set_xticklabels(patch_names, rotation=45, ha="right")
    ax.grid(True, axis="y", alpha=0.7)
    ax.set_ylabel("相对标称灰度偏差 (%)" if has_nominal else "（无标称值，仅显示样本数）")
    ax2.set_ylabel("有效帧数 n")
    ax.set_xlabel("灰块")
    ax.axhline(0, color="#c3c2b7", linewidth=1.0)
    ax.set_title("各灰块读数偏差与有效样本数(红纹柱=该块被排除/不可信)", fontsize=12)
    h1, l1 = ax.get_legend_handles_labels()
    h2, l2 = ax2.get_legend_handles_labels()
    ax.legend(h1 + h2, l1 + l2, fontsize=8, ncol=2, framealpha=0.92,
              loc="center right")
    # 右轴只标整数帧刻度, 并在底部留白使 n=0 的空缺与柱区分
    n_max = max(
        (s.n_frames for grp in group_results.values() for s in grp["summaries"]),
        default=1,
    )
    ax2.set_ylim(-0.6, max(n_max, 1) + 0.8)
    ax2.set_yticks(range(0, max(n_max, 1) + 1))
    fig.tight_layout()
    fig.savefig(path, dpi=150)
    plt.close(fig)
