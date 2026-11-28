"""双栏预览: 原存储像素 vs 按显示比例重采样后的画面。

同一画面位置(用显示坐标指定)在两张图上都画十字标记, 可以直接看出
非方形像素在规范化前后分别落在哪、横向被压缩/展开了多少。
"""

from __future__ import annotations

from pathlib import Path

import matplotlib

matplotlib.use("Agg")  # 无显示环境也能出图
import matplotlib.pyplot as plt
import numpy as np
from PIL import Image

from .frames import extract_frame
from .geometry import Geometry, round_to_even

# 优先使用系统自带的中文字体; 找不到时回退英文标签, 避免方框乱码。
_CJK_CANDIDATES = ["PingFang SC", "Hiragino Sans GB", "Songti SC", "Arial Unicode MS"]
_AVAILABLE_FONTS = {f.name for f in matplotlib.font_manager.fontManager.ttflist}
CJK_FONT = next((f for f in _CJK_CANDIDATES if f in _AVAILABLE_FONTS), None)
if CJK_FONT:
    plt.rcParams["font.sans-serif"] = [CJK_FONT]
plt.rcParams["axes.unicode_minus"] = False


def _t(zh: str, en: str) -> str:
    """有中文字体用中文, 否则用英文。"""
    return zh if CJK_FONT else en


def _display_to_storage(dx: float, dy: float, geom: Geometry) -> tuple[float, float]:
    """显示坐标 -> 存储像素坐标(仅 x 随 SAR 变化, y 不变)。"""
    return dx / float(geom.effective_sar), dy


def make_preview(
    path: str | Path,
    geom: Geometry,
    out_png: str | Path,
    frame_index: int = 0,
    marker_display: tuple[float, float] | None = None,
) -> Path:
    """生成原像素/显示比例对照 PNG, 返回输出路径。"""
    out_png = Path(out_png)
    out_png.parent.mkdir(parents=True, exist_ok=True)

    storage = extract_frame(path, frame_index, geom.width, geom.height)
    exact_disp_w = geom.display_width_exact
    # 预览画布与规范化导出使用同一偶数取整规则, 避免预览尺寸与成片不一致。
    disp_w = round_to_even(exact_disp_w)
    display = np.asarray(
        Image.fromarray(storage).resize((disp_w, geom.height), Image.Resampling.LANCZOS)
    )

    fig, axes = plt.subplots(1, 2, figsize=(12, 5.2), dpi=110)

    axes[0].imshow(storage, interpolation="nearest")
    title_raw = _t(
        f"原存储像素(逐像素)  {geom.width}x{geom.height}\nSAR={geom.effective_sar}",
        f"Raw storage pixels (1:1 sampling)  {geom.width}x{geom.height}\nSAR={geom.effective_sar}",
    )
    if geom.sar is None:
        title_raw = _t(
            f"原存储像素(逐像素)  {geom.width}x{geom.height}\nSAR 缺失, 按默认 1:1 解释",
            f"Raw storage pixels  {geom.width}x{geom.height}\nSAR missing -> default 1:1",
        )
    axes[0].set_title(title_raw)

    axes[1].imshow(display, interpolation="nearest")
    axes[1].set_title(
        _t(
            f"按显示比例重采样(偶数取整)  {disp_w}x{geom.height}\n"
            f"(精确显示宽 = {geom.width} x {geom.effective_sar} = {exact_disp_w:.4f})",
            f"Display-resampled (even-rounded)  {disp_w}x{geom.height}\n"
            f"(exact disp_w = {geom.width} x {geom.effective_sar} = {exact_disp_w:.4f})",
        )
    )

    if marker_display is not None:
        dx, dy = marker_display
        sx, sy = _display_to_storage(dx, dy, geom)
        for ax, x, y, tag in (
            (axes[0], sx, sy, _t(f"存储坐标({sx:.1f}, {sy:.1f})", f"storage ({sx:.1f}, {sy:.1f})")),
            (axes[1], dx, dy, _t(f"显示坐标({dx:.1f}, {dy:.1f})", f"display ({dx:.1f}, {dy:.1f})")),
        ):
            ax.axvline(x, color="lime", lw=1.2, ls="--")
            ax.axhline(y, color="lime", lw=1.2, ls="--")
            ax.plot(x, y, marker="+", color="lime", ms=14, mew=2)
            ax.annotate(
                tag, xy=(x, y), xytext=(6, 6), textcoords="offset points",
                color="lime", fontsize=8,
                bbox=dict(boxstyle="round,pad=0.25", fc="black", alpha=0.55, ec="none"),
            )

    for ax in axes:
        ax.set_xlabel("x (px)")
        ax.set_ylabel("y (px)")
        ax.tick_params(labelsize=8)

    # 留出边距, 保证十字标注不被坐标轴裁掉。
    axes[0].set_xlim(-geom.width * 0.06, geom.width * 1.06)
    axes[0].set_ylim(geom.height * 1.06, -geom.height * 0.06)
    axes[1].set_xlim(-disp_w * 0.06, disp_w * 1.06)
    axes[1].set_ylim(geom.height * 1.06, -geom.height * 0.06)

    fig.suptitle(
        _t(f"{Path(path).name} — 第 {frame_index} 帧", f"{Path(path).name} — frame {frame_index}"),
        fontsize=11,
    )
    fig.tight_layout()
    fig.savefig(out_png, bbox_inches="tight")
    plt.close(fig)
    return out_png
