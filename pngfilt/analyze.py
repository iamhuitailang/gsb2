"""逐行分析：源文件滤波器选择、像素还原、表格与 CSV 导出。"""

from __future__ import annotations

import csv

from .filters import FILTER_NAMES, unfilter
from .png_io import PngImage


def reconstruct(img: PngImage) -> list[bytearray]:
    """还原出逐行像素（灰度每行 width 字节，RGB 每行 3*width 字节）。"""
    return unfilter(img.raw, img.stride, img.bpp)


def row_pixels(img: PngImage, rows: list[bytearray], y: int) -> list[tuple[int, ...]]:
    """取第 y 行的像素元组列表：灰度为 (v,)，RGB 为 (r, g, b)。"""
    line = rows[y]
    ch = img.channels
    return [tuple(line[i : i + ch]) for i in range(0, img.stride, ch)]


def print_row_table(
    img: PngImage, rows: list[bytearray], max_rows: int = 20, max_pixels: int = 12
) -> None:
    """在终端逐行打印：行号、滤波器、该行前若干个还原像素与残差特征。"""
    choices = img.filter_types()
    print(f"文件: {img.source}")
    print(
        f"尺寸 {img.width}x{img.height}，位深 {img.bit_depth}，"
        f"颜色类型 {img.color_type}（{'灰度' if img.channels == 1 else 'RGB'}），"
        f"bpp={img.bpp}"
    )
    print(f"共 {img.height} 行；下表每行最多展示前 {max_pixels} 个像素\n")
    shown = min(img.height, max_rows)
    header = f"{'行':>4}  {'filter':<8}{'编号':>4}  还原像素（前若干个）"
    print(header)
    print("-" * max(60, len(header)))
    for y in range(shown):
        pixels = row_pixels(img, rows, y)[:max_pixels]
        if img.channels == 1:
            pix_text = " ".join(f"{p[0]:3d}" for p in pixels)
        else:
            pix_text = " ".join(f"({p[0]:3d},{p[1]:3d},{p[2]:3d})" for p in pixels)
        print(f"{y:>4}  {FILTER_NAMES[choices[y]]:<8}{choices[y]:>4}  {pix_text}")
    if img.height > shown:
        print(f"... 其余 {img.height - shown} 行已写入 CSV，用 --dump 可导出全部像素")


def export_csv(
    path: str, img: PngImage, rows: list[bytearray], dump_all_pixels: bool = False
) -> None:
    """导出逐行选择与还原像素。

    默认每行只写前 12 个像素（防止大文件 CSV 爆炸）；dump_all_pixels=True
    时写出全部像素，像素按颜色分量展开成 px0_r, px0_g, px0_b 列。
    """
    choices = img.filter_types()
    n_dump = img.width if dump_all_pixels else min(img.width, 12)
    header = ["row", "filter_code", "filter_name"]
    for x in range(n_dump):
        for c in range(img.channels):
            suffix = "" if img.channels == 1 else ("_r", "_g", "_b")[c]
            header.append(f"px{x}{suffix}")
    with open(path, "w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow(header)
        for y in range(img.height):
            line = rows[y]
            base = [y, choices[y], FILTER_NAMES[choices[y]]]
            vals: list[int] = []
            for x in range(n_dump):
                vals.extend(line[x * img.channels : (x + 1) * img.channels])
            writer.writerow(base + vals)
