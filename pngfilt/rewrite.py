"""按策略重写滤波器并落盘，再用独立图片库（Pillow）回读验证像素一致性。"""

from __future__ import annotations

import os
import zlib

from .filters import (
    FILTER_CODES,
    FILTER_NAMES,
    adaptive_choices,
    build_filtered,
)
from .png_io import PngImage, read_png, write_png
from .analyze import reconstruct

STRATEGIES = {
    "none": 0,
    "sub": 1,
    "up": 2,
    "average": 3,
    "paeth": 4,
    "adaptive": -1,   # 按内容逐行挑选
    "original": -2,   # 沿用源文件每行选择
}


def resolve_choices(img: PngImage, rows: list[bytearray], strategy: str):
    """把策略名解析成逐行滤波器编号列表。"""
    if strategy not in STRATEGIES:
        raise ValueError(f"未知策略 {strategy!r}，可选：{sorted(STRATEGIES)}")
    code = STRATEGIES[strategy]
    if strategy == "original":
        return list(img.filter_types())
    if strategy == "adaptive":
        choices, _costs = adaptive_choices(rows, img.bpp)
        return choices
    return [code] * img.height


def rewrite(
    img: PngImage, strategy: str, out_path: str, level: int = 6
) -> dict:
    """用指定策略重写并写出 PNG，返回尺寸/选择/压缩前后字节数等指标。"""
    rows = reconstruct(img)
    choices = resolve_choices(img, rows, strategy)
    filtered = build_filtered(rows, img.bpp, choices)
    compressed = zlib.compress(filtered, level)
    file_size = write_png(out_path, img, filtered, level=level)
    return {
        "strategy": strategy,
        "path": out_path,
        "choices": choices,
        "bytes_filtered": len(filtered),       # 压缩前（滤波后、deflate 前）
        "bytes_compressed": len(compressed),   # 压缩后 IDAT 载荷
        "file_size": file_size,                # 实际落盘总字节
        "level": level,
    }


def verify_roundtrip(img: PngImage, out_path: str) -> dict:
    """两层验证：本工具自解析 + Pillow 独立回读，均须与源像素逐字节相同。"""
    result: dict = {"ok": True, "checks": [], "errors": []}

    # 1) 用本工具自己读回，确认 IHDR 参数与逐行像素
    re_img = read_png(out_path)
    same_header = (
        re_img.width == img.width
        and re_img.height == img.height
        and re_img.bit_depth == img.bit_depth
        and re_img.color_type == img.color_type
    )
    result["checks"].append(("IHDR 参数（宽高/位深/颜色类型）保持原样", same_header))
    src_rows = reconstruct(img)
    out_rows = reconstruct(re_img)
    same_pixels_self = src_rows == out_rows
    result["checks"].append(("本工具自解析：还原像素逐字节一致", same_pixels_self))

    # 2) 用独立图片库 Pillow 回读，与 Pillow 解码的原图比对
    try:
        from PIL import Image
    except ImportError:
        result["ok"] = False
        result["errors"].append("未安装 Pillow，无法做独立库回读验证")
        return result

    with Image.open(img.source) as a, Image.open(out_path) as b:
        mode_ok = a.mode == b.mode
        size_ok = a.size == b.size
        result["checks"].append((f"Pillow：模式 {a.mode} 与尺寸 {a.size} 一致", mode_ok and size_ok))
        pixels_ok = a.tobytes() == b.tobytes()
        result["checks"].append(("Pillow 独立回读：像素数据逐字节一致", pixels_ok))

    result["ok"] = all(ok for _name, ok in result["checks"])
    return result


def benchmark(img: PngImage, out_dir: str, base_name: str, level: int = 6) -> list[dict]:
    """对全部策略各写一份文件（同一压缩级别），返回带验证结果的指标列表。"""
    os.makedirs(out_dir, exist_ok=True)
    reports = []
    for strategy in STRATEGIES:
        out_path = os.path.join(out_dir, f"{base_name}.{strategy}.z{level}.png")
        info = rewrite(img, strategy, out_path, level=level)
        info["verify"] = verify_roundtrip(img, out_path)
        reports.append(info)
    return reports


def format_choice_counts(choices: list[int]) -> str:
    """把逐行选择汇总成 'Up×80, Sub×20' 形式。"""
    counts: dict[int, int] = {}
    for c in choices:
        counts[c] = counts.get(c, 0) + 1
    return ", ".join(
        f"{FILTER_NAMES[code]}×{counts[code]}"
        for code in sorted(counts, key=lambda k: -counts[k])
    )
