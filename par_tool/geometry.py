"""PAR 几何计算: 显示尺寸、偶数取整、显示比例误差。

约定:
- SAR = num / den (像素宽 / 像素高)。
- 显示宽 Wd = 像素宽 W * SAR; 显示高 Hd = 像素高 H(高方向像素始终为方形基准)。
- 规范化 = 在像素平面上把每帧重采样到显示尺寸, 再把 SAR 标记改写为 1:1,
  整张画面的全部像素都参与缩放, 不裁剪、不靠拉伸另一条边凑尺寸。
"""

from __future__ import annotations

import fractions
import math
from dataclasses import dataclass

# H.264/H.265 的 yuv420p 等常见编码只接受偶数宽高; 规范化默认按 2 取整。
EVEN_STEP = 2
DEFAULT_SAR = fractions.Fraction(1, 1)


def round_to_even(value: float) -> int:
    """返回 >= 2、且为偶数的最接近整数(并列时向上取, 保证不丢画面)。"""
    n = int(math.floor(value + 0.5))
    if n < EVEN_STEP:
        n = EVEN_STEP
    if n % 2:
        # 与上下两个偶数等距时选更大的那个: 宁可多留一行也不裁掉一行。
        n_lo, n_hi = n - 1, n + 1
        n = n_hi if abs(value - n_hi) <= abs(value - n_lo) else n_lo
    return n


@dataclass
class Geometry:
    """一个视频流的 PAR 几何信息。"""

    width: int                      # 像素宽
    height: int                     # 像素高
    sar: fractions.Fraction | None  # 文件中标记的 SAR; None 表示缺失
    sar_source: str                 # "stream"(流内标记) / "default"(缺失, 用默认值)
    default_sar: fractions.Fraction  # 缺失时实际采用的默认值

    @property
    def effective_sar(self) -> fractions.Fraction:
        """实际参与计算的 SAR: 有标记用标记, 否则用默认方形像素 1:1。"""
        return self.sar if self.sar is not None else self.default_sar

    @property
    def display_width_exact(self) -> float:
        """按 SAR 算出的精确显示宽(可能是小数)。"""
        return self.width * float(self.effective_sar)

    @property
    def display_height(self) -> int:
        """显示高 = 像素高(高方向不缩放)。"""
        return self.height

    @property
    def pixel_dar(self) -> fractions.Fraction:
        """存储像素本身的宽高比 W/H。"""
        return fractions.Fraction(self.width, self.height)

    @property
    def display_dar(self) -> fractions.Fraction:
        """标记声明的显示画幅比 DAR = W/H * SAR。"""
        return self.pixel_dar * self.effective_sar


@dataclass
class NormalizePlan:
    """规范化到方形像素的尺寸方案与误差。"""

    src: Geometry
    out_width: int            # 取整后的偶数输出宽
    out_height: int           # 取整后的偶数输出高
    exact_width: float        # 取整前的精确显示宽
    exact_height: float       # 取整前的精确显示高(= 像素高)
    round_step: int           # 取整粒度(2 = 偶数)
    width_round_delta: float  # 取整带来的宽方向像素偏差
    sar_error: float          # 输出相对真实显示比例的相对误差(带符号)
    sar_error_abs_pct: float  # 相对误差绝对值(百分比)
    exact_dar: float          # 取整前真实显示画幅比
    actual_dar: float         # 取整后实际输出画幅比

    def explain(self) -> str:
        """生成人类可读的取整依据说明。"""
        g = self.src
        lines = [
            f"源像素: {g.width}x{g.height}, SAR={_fmt_frac(g.effective_sar)}"
            + ("" if g.sar is not None else f" (文件缺失, 采用默认 {_fmt_frac(g.default_sar)})"),
            f"精确显示尺寸: {self.exact_width:.4f} x {self.exact_height:.4f}",
            f"偶数取整(step={self.round_step}, 等距向上取, 只补不裁): "
            f"{self.exact_width:.4f} -> {self.out_width}, "
            f"{self.exact_height:.4f} -> {self.out_height}",
            f"输出实际 DAR={self.actual_dar:.6f}, 目标 DAR={self.exact_dar:.6f}",
            f"显示比例相对误差: {self.sar_error:+.6f} "
            f"({self.sar_error_abs_pct:.4f}%, 宽方向偏差 {self.width_round_delta:+.4f} px)",
        ]
        return "\n".join(lines)


def _fmt_frac(f: fractions.Fraction) -> str:
    if f.denominator == 1:
        return f"{f.numerator}:1"
    return f"{f.numerator}:{f.denominator}"


def plan_normalize(geom: Geometry, round_step: int = EVEN_STEP) -> NormalizePlan:
    """计算规范化方案: 全画面缩放到显示尺寸并对齐偶数网格。

    高方向保持像素高(本身即显示高), 宽方向按 SAR 展开后取偶数。
    若高度本身是奇数(极少见), 同样向偶数取整, 此时两个方向都缩放,
    但缩放比分别独立报告, 画面内容仍完整保留。
    """
    exact_w = geom.display_width_exact
    exact_h = float(geom.height)

    if round_step == EVEN_STEP:
        out_w = round_to_even(exact_w)
        out_h = round_to_even(exact_h)
    else:
        out_w = max(1, int(round(exact_w)))
        out_h = max(1, int(round(exact_h)))

    exact_dar = exact_w / exact_h
    actual_dar = out_w / out_h
    sar_error = (actual_dar - exact_dar) / exact_dar

    return NormalizePlan(
        src=geom,
        out_width=out_w,
        out_height=out_h,
        exact_width=exact_w,
        exact_height=exact_h,
        round_step=round_step,
        width_round_delta=out_w - exact_w,
        sar_error=sar_error,
        sar_error_abs_pct=abs(sar_error) * 100.0,
        exact_dar=exact_dar,
        actual_dar=actual_dar,
    )
