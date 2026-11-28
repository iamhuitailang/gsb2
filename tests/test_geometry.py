"""几何与取整的单元测试: 纯计算, 不依赖 ffmpeg。

运行: python3 -I tests/test_geometry.py
"""

import fractions
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from par_tool.geometry import (  # noqa: E402
    Geometry,
    plan_normalize,
    round_to_even,
)


def _geom(w, h, sar):
    if sar is None:
        return Geometry(w, h, None, "default", fractions.Fraction(1, 1))
    return Geometry(w, h, fractions.Fraction(*sar), "stream", fractions.Fraction(1, 1))


def test_round_to_even():
    assert round_to_even(402.6667) == 402      # 最近偶数在下方
    assert round_to_even(401.4) == 402
    assert round_to_even(192.0) == 192
    assert round_to_even(193.0) == 194         # 等距时按"只补不裁"向上取
    assert round_to_even(1.4) == 2            # 不允许小于 2
    print("test_round_to_even OK")


def test_square_pixel_passthrough():
    g = _geom(320, 240, (1, 1))
    p = plan_normalize(g)
    assert (p.out_width, p.out_height) == (320, 240)
    assert p.sar_error == 0.0
    print("test_square_pixel_passthrough OK")


def test_anamorphic_integer_expansion():
    # 288 * 4/3 = 384 整数, 零误差。
    g = _geom(288, 240, (4, 3))
    p = plan_normalize(g)
    assert (p.out_width, p.out_height) == (384, 240)
    assert abs(p.exact_width - 384.0) < 1e-9
    assert p.sar_error == 0.0
    print("test_anamorphic_integer_expansion OK")


def test_fractional_expansion_reports_error():
    # 302 * 4/3 = 402.6667 -> 偶数 402, 必须报告非零 DAR 误差。
    g = _geom(302, 222, (4, 3))
    p = plan_normalize(g)
    assert p.out_width == 402 and p.out_height == 222
    assert p.out_width % 2 == 0 and p.out_height % 2 == 0
    assert p.width_round_delta < 0                      # 向下靠
    assert 0 < p.sar_error_abs_pct < 1.0                # 误差在半个像素量级
    # 手算复核: 目标 DAR=402.6667/222, 实际=402/222
    exact_dar = (302 * 4 / 3) / 222
    actual_dar = 402 / 222
    assert abs(p.sar_error - (actual_dar - exact_dar) / exact_dar) < 1e-9
    print("test_fractional_expansion_reports_error OK")


def test_missing_sar_uses_default():
    g = _geom(288, 240, None)
    assert g.effective_sar == fractions.Fraction(1, 1)
    assert g.sar_source == "default"
    p = plan_normalize(g)
    assert (p.out_width, p.out_height) == (288, 240)   # 默认方形 => 尺寸不变
    print("test_missing_sar_uses_default OK")


def test_display_geometry_relationships():
    g = _geom(288, 240, (4, 3))
    assert g.display_height == 240
    assert abs(g.display_width_exact - 384.0) < 1e-9
    # DAR = W/H * SAR
    assert g.display_dar == fractions.Fraction(288, 240) * fractions.Fraction(4, 3)
    print("test_display_geometry_relationships OK")


if __name__ == "__main__":
    test_round_to_even()
    test_square_pixel_passthrough()
    test_anamorphic_integer_expansion()
    test_fractional_expansion_reports_error()
    test_missing_sar_uses_default()
    test_display_geometry_relationships()
    print("\n全部几何单元测试通过")
