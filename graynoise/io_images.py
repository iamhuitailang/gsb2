"""灰度图组读取。

只做读取与一致性检查: 同一组内所有帧必须同尺寸; 多组之间也要求同尺寸,
因为采样框坐标是全局共用的。16-bit PNG/TIFF 保留原始灰度级, 不做归一化。
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image

# 允许的输入后缀(与 glob 模式配合, 模式可在配置里覆盖)
SUPPORTED_SUFFIXES = {".png", ".tif", ".tiff", ".bmp", ".jpg", ".jpeg"}


@dataclass
class Frame:
    path: Path
    data: np.ndarray  # 二维 uint8/uint16 等, 统计时统一转 float64


def _read_gray(path: Path) -> np.ndarray:
    # 合成图为 16-bit PNG; convert("I") 对 16 位图像保留位深, 对 8 位图像提升为 32 位整数
    with Image.open(path) as im:
        if im.mode not in ("L", "I", "I;16"):
            im = im.convert("L")
        arr = np.asarray(im)
    if arr.ndim != 2:
        raise ValueError(f"{path} 不是单通道灰度图, shape={arr.shape}")
    return arr


def load_group(image_dir: str | Path, pattern: str = "*.png") -> list[Frame]:
    """按文件名排序读取一组图。"""
    base = Path(image_dir)
    if not base.is_dir():
        raise FileNotFoundError(f"图像目录不存在: {base}")
    paths = sorted(
        p for p in base.glob(pattern)
        if p.suffix.lower() in SUPPORTED_SUFFIXES
    )
    if not paths:
        raise FileNotFoundError(f"{base} 下没有匹配 {pattern} 的灰度图")
    frames: list[Frame] = []
    shape: tuple[int, ...] | None = None
    for p in paths:
        arr = _read_gray(p)
        if shape is None:
            shape = arr.shape
        elif arr.shape != shape:
            raise ValueError(
                f"组内图像尺寸不一致: {p} 为 {arr.shape}, 首帧为 {shape}"
            )
        frames.append(Frame(path=p, data=arr))
    return frames


def check_same_shape(groups: dict[str, list[Frame]]) -> tuple[int, int]:
    """确认所有组同尺寸, 返回 (height, width)。"""
    shapes = {name: frames[0].data.shape for name, frames in groups.items()}
    unique = set(shapes.values())
    if len(unique) != 1:
        raise ValueError(f"各组图像尺寸不一致, 无法共用采样框: {shapes}")
    h, w = next(iter(unique))
    return int(h), int(w)
