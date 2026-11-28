"""汇总对比报告：文件长度、压缩前后字节数、残差特征与文字解释。"""

from __future__ import annotations

import os
import zlib

from .filters import FILTER_NAMES, residual_stats
from .png_io import PngImage, read_png
from .rewrite import STRATEGIES, format_choice_counts
from .analyze import reconstruct

# 每张合成图的内容特征，解释残差来源时直接引用
CONTENT_HINT = {
    "vertical_stripes": "竖条：列方向恒定，上下像素完全相同，仅在条带边缘横向跳变",
    "horizontal_gradient": "横向缓变：每行内容一致，沿 x 线性缓变",
    "random": "随机纹理：像素独立均匀分布，局部预测没有信息优势",
}


def source_idat_bytes(path: str) -> int:
    """统计源文件 IDAT 拼接后的压缩字节数（跨多个 IDAT chunk 求和）。"""
    img = read_png(path)  # 复用校验逻辑；这里只需要 chunk 列表
    total = 0
    with open(path, "rb") as f:
        data = f.read()
    from .png_io import _chunks

    for ctype, body, _ in _chunks(data):
        if ctype == b"IDAT":
            total += len(body)
    return total


def print_benchmark(
    img: PngImage, reports: list[dict], content_hint: str | None = None
) -> None:
    """打印一张图在全部策略下的对比表与解释。"""
    src_size = os.path.getsize(img.source)
    src_idat = source_idat_bytes(img.source)
    rows = reconstruct(img)
    stats = residual_stats(rows, img.bpp)

    print("=" * 78)
    print(f"图像：{img.source}")
    if content_hint:
        print(f"内容：{content_hint}")
    print(
        f"源文件落盘 {src_size} 字节，其中 IDAT 压缩载荷 {src_idat} 字节；"
        f"滤波后未压缩数据固定为 {len(img.raw)} 字节"
    )
    print(f"所有重写文件使用同一 deflate 级别 z{reports[0]['level']}，IHDR 与附属 chunk 保持原样")
    print("-" * 78)
    print(
        f"{'策略':<10}{'滤波器选择':<26}{'压缩前':>9}{'IDAT':>9}"
        f"{'落盘':>9}{'相对源':>9}{'回读':>6}"
    )
    # 源文件一行（它的压缩级别未知，仅作参照）
    print(
        f"{'source':<10}{format_choice_counts(img.filter_types()):<26}"
        f"{len(img.raw):>9}{src_idat:>9}{src_size:>9}{'100.0%':>9}{'—':>6}"
    )
    for r in reports:
        verify = "OK" if r["verify"]["ok"] else "FAIL"
        ratio = r["file_size"] / src_size * 100
        print(
            f"{r['strategy']:<10}{format_choice_counts(r['choices']):<26}"
            f"{r['bytes_filtered']:>9}{r['bytes_compressed']:>9}"
            f"{r['file_size']:>9}{ratio:>8.1f}%{verify:>6}"
        )

    # 残差特征表：解释落盘大小差异的根因
    print("-" * 78)
    print("各滤波器残差特征（压缩前；零残差越多、绝对残差越小，deflate 越容易压缩）")
    print(f"{'filter':<10}{'平均|残差|':>12}{'零字节占比':>14}{'绝对值总和':>14}")
    for code in range(5):
        s = stats[code]
        print(
            f"{code} {FILTER_NAMES[code]:<8}{s['mean_abs']:>12.2f}"
            f"{s['zero_ratio'] * 100:>13.1f}%{s['abs_sum']:>14}"
        )
    _explain(img, reports, stats)


def _explain(img: PngImage, reports: list[dict], stats: dict) -> None:
    """结合内容与残差统计，解释最优/最差策略以及「为何反而更大」。"""
    by_strategy = {r["strategy"]: r for r in reports}
    best = min(reports, key=lambda r: r["file_size"])
    worst = max(reports, key=lambda r: r["file_size"])
    print("-" * 78)
    print("解读：")
    print(
        f"  · 最省：{best['strategy']}（{best['file_size']} 字节）；"
        f"最大：{worst['strategy']}（{worst['file_size']} 字节），"
        f"相差 {worst['file_size'] - best['file_size']} 字节。"
    )
    # 固定策略的残差统计与落盘大小排序是否一致
    fixed = {name: r for name, r in by_strategy.items() if STRATEGIES[name] >= 0}
    size_order = sorted(fixed, key=lambda n: fixed[n]["file_size"])
    stat_order = sorted(fixed, key=lambda n: stats[STRATEGIES[n]]["abs_sum"])
    print(
        "  · 固定滤波器按落盘大小排序：" + " < ".join(size_order)
    )
    print(
        "  · 按残差绝对值总和排序：    " + " < ".join(stat_order)
        + ("（一致，残差启发式预测准确）" if size_order == stat_order else "（不一致，见下）")
    )
    if size_order != stat_order:
        print(
            "  · 排序不一致说明：deflate 利用的不只是残差幅度，还有字节的重复"
            "模式与局部上下文；绝对值总和更小但分布更散，同样可能压得更差。"
        )
    # 解释「某种选择为何在这张图上反而更大」：最差固定策略 vs 最优固定策略
    worst_name = size_order[-1]
    best_name = size_order[0]
    s_bad = stats[STRATEGIES[worst_name]]
    s_good = stats[STRATEGIES[best_name]]
    if fixed[worst_name]["file_size"] == fixed[best_name]["file_size"]:
        # 完全平局（典型：随机噪声，任何预测都没有信息优势）
        print(
            f"  · {worst_name} 与 {best_name} 落盘完全相同：五种滤波器的残差统计"
            "几乎一致、零残差都接近 0，说明像素间不存在可利用的局部相关性，"
            "换滤波器只是在等概率的字节分布之间搬家，deflate 输出自然不变。"
        )
        print(
            f"    参考数值：{worst_name} 平均|残差| {s_bad['mean_abs']:.2f}，"
            f"{best_name} 平均|残差| {s_good['mean_abs']:.2f}，差距在舍入量级。"
        )
        return
    print(
        f"  · {worst_name} 为何反而更大：它的平均|残差| {s_bad['mean_abs']:.2f}、"
        f"零残差 {s_bad['zero_ratio'] * 100:.1f}%；{best_name} 则是 "
        f"平均|残差| {s_good['mean_abs']:.2f}、零残差 {s_good['zero_ratio'] * 100:.1f}%。"
    )
    if s_bad["abs_sum"] < s_good["abs_sum"]:
        # 反直觉场景：残差更小却压得更差
        print(
            "    注意这里残差绝对值总和更小的反而更大——deflate 的 LZ77+Huffman "
            "奖励「高频重复的字节模式」（例如每行都是同一个常量，可整段回填），"
            "而不是稀疏的小残差。滤波器把像素变「小」不等于变得「可重复」，"
            "这正是只看单行残差代价的自适应启发式会失准的地方。"
        )
    else:
        print(
            "    预测方向与图中真实的相关方向不匹配时，滤波器本身在制造熵："
            "残差幅度大、零残差少，deflate 无从压缩。"
        )
    # 自适应与最优固定策略的对比
    if "adaptive" in by_strategy:
        ada = by_strategy["adaptive"]
        print(
            f"  · adaptive 逐行挑选基于单行残差绝对值之和（libpng 同款启发式），"
            f"选中行数：{format_choice_counts(ada['choices'])}；"
            "它不保证全局 deflate 最优——每行独立决策忽略了跨行重复模式，"
            "且 filter 选择字节本身也是压缩输入的一部分。"
        )
    print()
