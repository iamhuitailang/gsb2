"""合成测试素材: 一串沿弧线移动的小点(星轨) + 两条突然出现的亮线。

所有画面元素都由程序画出, 不引用任何外部图片:
* 背景: 低亮度 + 每帧确定的随机噪声(给定 seed 完全可复现);
* 星点: 高斯光斑(PSF), 中心沿圆弧匀速运动, 叠最大值后形成弧线星轨;
* 亮线: 整数 Bresenham 光栅化的直线, 只在指定的两帧出现。

每个场景同时保存:
* ``frames/``  含亮线的"实际输入帧";
* ``clean/``   不含亮线的干净帧(真值来源);
* ``meta.json`` 生成参数与亮线事件(可直接反推排除矩形);
* ``truth_stack.png`` / ``truth_source.npy`` 干净帧的叠帧与来源图。
"""

from __future__ import annotations

import json
import os

import numpy as np

from .geometry import bresenham
from .io_utils import save_gray, save_source_png
from .stack import TIE_RULE, lightening_stack


def gaussian_stamp(radius=2, sigma=1.0):
    """归一化高斯光斑核(模拟星点 PSF), 峰值为 1。"""
    yy, xx = np.mgrid[-radius : radius + 1, -radius : radius + 1]
    kernel = np.exp(-(xx * xx + yy * yy) / (2.0 * sigma * sigma))
    return kernel / kernel.max()


def _stamp_point(frame, cx, cy, peak, stamp):
    """在整数像素 (cx, cy) 上按高斯核叠加一个星点, 超亮截断到 255。"""
    h, w = frame.shape
    r = stamp.shape[0] // 2
    for dy in range(-r, r + 1):
        for dx in range(-r, r + 1):
            x, y = cx + dx, cy + dy
            if 0 <= x < w and 0 <= y < h:
                # 先转 Python int 再相加, 避免 uint8 回绕, 最后截断回 [0,255]。
                val = int(frame[y, x]) + int(round(peak * stamp[dy + r, dx + r]))
                frame[y, x] = min(255, max(0, val))


def _draw_line(frame, p0, p1, value):
    """用 Bresenham 点画一条单像素亮线(只画程序能画出来的点和线)。"""
    for x, y in bresenham(p0, p1):
        if 0 <= y < frame.shape[0] and 0 <= x < frame.shape[1]:
            frame[y, x] = value


def generate_dataset(out_dir, seed=20261201, width=160, height=120,
                     n_frames=36, n_stars=12, line_value=255):
    """生成整套合成素材并落盘, 返回 meta 字典。"""
    rng = np.random.default_rng(seed)
    frames_dir = os.path.join(out_dir, "frames")
    clean_dir = os.path.join(out_dir, "clean")
    os.makedirs(frames_dir, exist_ok=True)
    os.makedirs(clean_dir, exist_ok=True)

    stamp = gaussian_stamp(radius=2, sigma=1.0)

    # 每颗星: 圆弧中心、半径、起始角、角速度、基础峰值亮度。
    # 中心留出 radius 余量, 保证整段弧线都在画面内。
    stars = []
    for _ in range(n_stars):
        radius = float(rng.uniform(min(height, width) * 0.12, min(height, width) * 0.34))
        cx = float(rng.uniform(radius + 2, width - radius - 2))
        cy = float(rng.uniform(radius + 2, height - radius - 2))
        a0 = float(rng.uniform(0.0, 2.0 * np.pi))
        sweep = float(rng.uniform(0.7, 1.6))  # 整串帧扫过的弧度
        omega = sweep / max(1, n_frames - 1)
        peak = int(rng.integers(140, 215))
        stars.append({"center": [cx, cy], "radius": radius, "a0": a0,
                      "omega": omega, "peak": peak})

    # 两条亮线, 落在中间的两帧, 斜穿画面并压过若干星轨。
    line_frames = sorted(int(x) for x in rng.choice(
        np.arange(n_frames // 3, 2 * n_frames // 3), size=2, replace=False))
    line_events = []
    for fi in line_frames:
        p0 = [int(rng.integers(4, width // 3)), int(rng.integers(4, height - 5))]
        p1 = [int(rng.integers(2 * width // 3, width - 5)), int(rng.integers(4, height - 5))]
        line_events.append({"frame": int(fi), "p0": p0, "p1": p1, "value": int(line_value)})

    file_names = [f"f{i:03d}.png" for i in range(n_frames)]
    clean_all = np.zeros((n_frames, height, width), dtype=np.uint8)

    for t, name in enumerate(file_names):
        # 暗背景 + 每帧独立噪声: 大部分暗像素各帧亮度不同, 同值平局仍会自然出现。
        base = int(rng.integers(5, 9))
        clean = base + rng.integers(0, 5, size=(height, width)).astype(np.uint8)

        for s in stars:
            angle = s["a0"] + s["omega"] * t
            cx = s["center"][0] + s["radius"] * np.cos(angle)
            cy = s["center"][1] + s["radius"] * np.sin(angle)
            # 轻微的逐帧亮度抖动, 不改变轨迹。
            flicker = 1.0 + 0.08 * float(rng.uniform(-1.0, 1.0))
            _stamp_point(clean, int(round(cx)), int(round(cy)),
                         int(round(s["peak"] * flicker)), stamp)

        contaminated = clean.copy()
        for ev in line_events:
            if ev["frame"] == t:
                _draw_line(contaminated, ev["p0"], ev["p1"], ev["value"])

        clean_all[t] = clean
        save_gray(os.path.join(clean_dir, name), clean)
        save_gray(os.path.join(frames_dir, name), contaminated)

    # 干净真值: 同样的公开规则叠帧。
    truth_stack, truth_source, truth_missing = lightening_stack(clean_all)
    save_gray(os.path.join(out_dir, "truth_stack.png"), truth_stack)
    np.save(os.path.join(out_dir, "truth_source.npy"), truth_source)
    save_source_png(os.path.join(out_dir, "truth_source.png"), truth_source, n_frames)
    assert not truth_missing.any(), "无排除的干净场景不应出现缺失像素"

    meta = {
        "seed": int(seed),
        "width": int(width),
        "height": int(height),
        "n_frames": int(n_frames),
        "n_stars": int(n_stars),
        "line_value": int(line_value),
        "tie_rule": TIE_RULE,
        "frames_dir": "frames",
        "clean_dir": "clean",
        "files": [f"frames/{n}" for n in file_names],
        "stars": stars,
        "line_events": line_events,
    }
    with open(os.path.join(out_dir, "meta.json"), "w", encoding="utf-8") as fh:
        json.dump(meta, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    return meta
