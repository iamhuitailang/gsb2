"""ffmpeg 抽帧工具: 取指定帧的原始存储像素 RGB 数据, 不应用任何 SAR 显示变换。"""

from __future__ import annotations

import subprocess
from pathlib import Path

import numpy as np
from PIL import Image


def extract_frame(path: str | Path, index: int, width: int, height: int) -> np.ndarray:
    """抽取第 index 帧(0 起), 返回 HxWx3 的 uint8 RGB 数组(存储像素原样)。

    select 滤镜在解码后、任何缩放前选帧, 保证拿到的是文件里真实的像素排布。
    """
    cmd = [
        "ffmpeg", "-hide_banner", "-loglevel", "error",
        "-i", str(path),
        "-vf", f"select=eq(n\\,{index})",
        "-vframes", "1",
        "-f", "rawvideo", "-pix_fmt", "rgb24",
        "-",
    ]
    proc = subprocess.run(cmd, capture_output=True, check=False)
    if proc.returncode != 0:
        raise RuntimeError(f"抽帧失败 {path}[{index}]: {proc.stderr.decode().strip()}")
    expected = width * height * 3
    if len(proc.stdout) < expected:
        raise RuntimeError(f"抽帧数据不足: 得到 {len(proc.stdout)} 字节, 期望 {expected}")
    return np.frombuffer(proc.stdout[:expected], dtype=np.uint8).reshape(height, width, 3).copy()


def extract_all_frames(path: str | Path, width: int, height: int) -> np.ndarray:
    """抽取全部帧, 返回 NxHxWx3 数组。"""
    cmd = [
        "ffmpeg", "-hide_banner", "-loglevel", "error",
        "-i", str(path),
        "-f", "rawvideo", "-pix_fmt", "rgb24",
        "-",
    ]
    proc = subprocess.run(cmd, capture_output=True, check=False)
    if proc.returncode != 0:
        raise RuntimeError(f"全片抽帧失败 {path}: {proc.stderr.decode().strip()}")
    frame_size = width * height * 3
    n = len(proc.stdout) // frame_size
    if n == 0:
        raise RuntimeError(f"未抽到任何帧: {path}")
    return np.frombuffer(proc.stdout[: n * frame_size], dtype=np.uint8).reshape(
        n, height, width, 3
    ).copy()


def to_image(arr: np.ndarray) -> Image.Image:
    return Image.fromarray(arr, mode="RGB")
