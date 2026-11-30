"""图像读写与来源图着色。

只处理灰度(单通道)图像; 读图用 Pillow, 噪声/合成在 :mod:`starstack.synth`。
"""

from __future__ import annotations

import hashlib
import os

import numpy as np
from PIL import Image


def load_gray(path):
    """读一张灰度图, 返回 ``(H, W)`` uint8 数组。"""
    with Image.open(path) as im:
        arr = np.asarray(im.convert("L"), dtype=np.uint8)
    if arr.ndim != 2:
        raise ValueError(f"{path} 转灰度后不是二维数组: {arr.shape}")
    return arr


def save_gray(path, arr):
    """把二维亮度数组存成 PNG(自动按 dtype 转 uint8)。"""
    arr = np.asarray(arr)
    if arr.dtype != np.uint8:
        if float(arr.min()) < 0 or float(arr.max()) > 255:
            raise ValueError("非 uint8 图像超出 [0, 255], 无法直接保存")
        arr = arr.astype(np.uint8)
    Image.fromarray(arr, mode="L").save(path)


def load_frames(paths):
    """按给定路径顺序读图, 返回 ``(N, H, W)`` uint8 数组。"""
    if not paths:
        raise ValueError("帧名单为空")
    frames = [load_gray(p) for p in paths]
    shape = frames[0].shape
    for i, f in enumerate(frames[1:], start=1):
        if f.shape != shape:
            raise ValueError(f"第 {i} 帧形状 {f.shape} 与首帧 {shape} 不一致")
    return np.stack(frames, axis=0)


def sha256_file(path, chunk=1 << 16):
    """计算文件 SHA-256, 写进 manifest 用于重跑一致性核对。"""
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for block in iter(lambda: fh.read(chunk), b""):
            h.update(block)
    return h.hexdigest()


def _hsv_to_rgb(h, s, v):
    """向量化 HSV->RGB, h∈[0,1), s,v∈[0,1], 返回 0..255 uint8。"""
    h = np.mod(h, 1.0)
    i = np.floor(h * 6.0).astype(np.int32)
    f = h * 6.0 - i
    p = v * (1.0 - s)
    q = v * (1.0 - f * s)
    t = v * (1.0 - (1.0 - f) * s)
    r = np.choose(i % 6, [v, q, p, p, t, v])
    g = np.choose(i % 6, [t, v, v, q, p, p])
    b = np.choose(i % 6, [p, p, t, v, v, q])
    return (np.stack([r, g, b], axis=-1) * 255.0 + 0.5).astype(np.uint8)


def colorize_source(source, n_frames, missing_color=(255, 0, 0)):
    """把来源帧索引图着成彩色 PNG 用的 RGB 数组。

    每个帧索引一个确定的 HSV 色相; -1(无可用帧)用纯红标记,
    色相从 0.05 开始避开红色, 防止缺失与正常帧撞色。
    """
    source = np.asarray(source)
    h, w = source.shape
    rgb = np.zeros((h, w, 3), dtype=np.uint8)
    valid = source >= 0
    if n_frames > 0:
        hue = np.where(valid, 0.05 + (source.astype(np.float64) + 0.5) / n_frames * 0.9, 0.0)
        sat = np.full((h, w), 0.85)
        val = np.full((h, w), 0.95)
        rgb_valid = _hsv_to_rgb(hue, sat, val)
        rgb[valid] = rgb_valid[valid]
    rgb[~valid] = np.asarray(missing_color, dtype=np.uint8)
    return rgb


def save_source_png(path, source, n_frames):
    """保存彩色来源图。"""
    rgb = colorize_source(source, n_frames)
    Image.fromarray(rgb, mode="RGB").save(path)


def save_missing_png(path, missing):
    """保存缺失图: 缺失像素白, 其余黑。"""
    Image.fromarray((np.asarray(missing, dtype=bool).astype(np.uint8) * 255), mode="L").save(path)


def save_provenance_csv(path, source, stacked, frame_paths):
    """逐像素来源表, 支持从坏点反查实际输入帧。

    列: ``y,x,frame_index,frame_file,brightness``;
    ``frame_index=-1`` 表示该点所有帧都不可用。
    """
    source = np.asarray(source)
    stacked = np.asarray(stacked)
    h, w = source.shape
    files = [os.path.basename(p) for p in frame_paths]
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("y,x,frame_index,frame_file,brightness\n")
        for y in range(h):
            for x in range(w):
                idx = int(source[y, x])
                name = files[idx] if 0 <= idx < len(files) else "MISSING"
                fh.write(f"{y},{x},{idx},{name},{int(stacked[y, x])}\n")
