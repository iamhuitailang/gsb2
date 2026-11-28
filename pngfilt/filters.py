"""PNG 五种逐行滤波器的正向编码与反向还原。

滤波器编号（PNG 规范）：
    0 None    不预测，filtered = raw
    1 Sub     预测值 = 左侧同色分量 a
    2 Up      预测值 = 上方同色分量 b
    3 Average 预测值 = floor((a + b) / 2)
    4 Paeth   Paeth 预测器（a, b, c 三邻域）

边界规则（规范 9.2）：
- 首行没有上一行：b、c 一律按 0 处理，因此首行的 Up/Average/Paeth
  会自然退化为 None/Sub 类行为；
- 每行开头的 bpp 个字节没有左邻：a、c 按 0 处理（bpp=每像素字节数，
  灰度为 1、RGB 为 3，保证「左侧像素的同一颜色分量」不会跨通道错位）。
所有加减都在字节域 mod 256 下进行。
"""

from __future__ import annotations

FILTER_CODES = (0, 1, 2, 3, 4)
FILTER_NAMES = {
    0: "None",
    1: "Sub",
    2: "Up",
    3: "Average",
    4: "Paeth",
}


def paeth(a: int, b: int, c: int) -> int:
    """Paeth 预测器：在左、上、左上三个值里挑与局部梯度最一致的一个。"""
    p = a + b - c
    pa = abs(p - a)
    pb = abs(p - b)
    pc = abs(p - c)
    if pa <= pb and pa <= pc:
        return a
    if pb <= pc:
        return b
    return c


def _neighbors(cur: bytes, prev: bytes | None, i: int, bpp: int) -> tuple[int, int, int]:
    """返回 (a, b, c)，自动套用首行与行首的零值边界规则。"""
    a = cur[i - bpp] if i >= bpp else 0
    b = prev[i] if prev is not None else 0
    c = prev[i - bpp] if (prev is not None and i >= bpp) else 0
    return a, b, c


def unfilter(raw: bytes, stride: int, bpp: int) -> list[bytearray]:
    """把带 filter 字节的解压数据还原成逐行像素（不含 filter 字节）。"""
    row_len = stride + 1
    if len(raw) % row_len != 0:
        raise ValueError("raw 长度与 stride 不匹配")
    rows: list[bytearray] = []
    prev: bytearray | None = None
    for offset in range(0, len(raw), row_len):
        code = raw[offset]
        line = raw[offset + 1 : offset + row_len]
        cur = bytearray(stride)
        for i, x in enumerate(line):
            a, b, c = _neighbors(cur, prev, i, bpp)
            if code == 0:  # None
                cur[i] = x
            elif code == 1:  # Sub
                cur[i] = (x + a) & 0xFF
            elif code == 2:  # Up
                cur[i] = (x + b) & 0xFF
            elif code == 3:  # Average
                cur[i] = (x + ((a + b) >> 1)) & 0xFF
            elif code == 4:  # Paeth
                cur[i] = (x + paeth(a, b, c)) & 0xFF
            else:  # read_png 已拦过，这里兜底
                raise ValueError(f"非法 filter type {code}")
        rows.append(cur)
        prev = cur
    return rows


def filter_scanline(code: int, cur: bytes, prev: bytes | None, bpp: int) -> bytes:
    """对一行已还原像素做正向滤波，返回不含 filter 字节的残差行。"""
    out = bytearray(len(cur))
    for i, x in enumerate(cur):
        a, b, c = _neighbors(cur, prev, i, bpp)
        if code == 0:
            pred = 0
        elif code == 1:
            pred = a
        elif code == 2:
            pred = b
        elif code == 3:
            pred = (a + b) >> 1
        elif code == 4:
            pred = paeth(a, b, c)
        else:
            raise ValueError(f"非法 filter type {code}")
        out[i] = (x - pred) & 0xFF
    return bytes(out)


def build_filtered(
    rows: list[bytearray], bpp: int, choices: list[int] | int
) -> bytes:
    """按逐行选择（列表）或单一固定选择（整数）重新编码成滤波字节流。"""
    if isinstance(choices, int):
        choices = [choices] * len(rows)
    if len(choices) != len(rows):
        raise ValueError("滤波器选择数量与行数不一致")
    out = bytearray()
    prev: bytearray | None = None
    for row, code in zip(rows, choices):
        if code not in FILTER_CODES:
            raise ValueError(f"非法 filter type {code}")
        out.append(code)
        out += filter_scanline(code, row, prev, bpp)
        prev = row
    return bytes(out)


def _signed_abs_cost(line: bytes) -> int:
    """libpng 同款代价：把残差字节当有符号数求绝对值之和。

    残差围绕 0 分布，字节 200 实际表示 -56，故 v>128 时取 256-v。
    """
    total = 0
    for v in line:
        total += v if v <= 128 else 256 - v
    return total


def adaptive_choices(
    rows: list[bytearray], bpp: int
) -> tuple[list[int], dict[int, list[int]]]:
    """逐行在五种滤波器里挑残差绝对值之和最小的（libpng 经典启发式）。

    返回 (每行选择, 每种滤波器在每行的代价表)。
    """
    choices: list[int] = []
    costs: dict[int, list[int]] = {code: [] for code in FILTER_CODES}
    prev: bytearray | None = None
    for row in rows:
        best_code, best_cost = 0, None
        for code in FILTER_CODES:
            cost = _signed_abs_cost(filter_scanline(code, row, prev, bpp))
            costs[code].append(cost)
            if best_cost is None or cost < best_cost:
                best_cost, best_code = cost, code
        choices.append(best_code)
        prev = row
    return choices, costs


def residual_stats(rows: list[bytearray], bpp: int) -> dict[int, dict[str, float]]:
    """统计每种滤波器在整张图上的残差特征，用于解释「为什么反而更大」。

    返回每种滤波器的：平均绝对残差、零残差字节占比、有符号绝对值总和。
    """
    n_bytes = len(rows) * (len(rows[0]) if rows else 0)
    stats: dict[int, dict[str, float]] = {}
    for code in FILTER_CODES:
        abs_sum = 0
        zeros = 0
        prev: bytearray | None = None
        for row in rows:
            for v in filter_scanline(code, row, prev, bpp):
                signed = v if v <= 128 else v - 256
                abs_sum += abs(signed)
                if v == 0:
                    zeros += 1
            prev = row
        stats[code] = {
            "mean_abs": abs_sum / n_bytes if n_bytes else 0.0,
            "zero_ratio": zeros / n_bytes if n_bytes else 0.0,
            "abs_sum": abs_sum,
        }
    return stats
