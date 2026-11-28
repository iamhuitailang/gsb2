"""自己生成三种特征明确的小图，供滤波器策略对比。

- 竖条 vertical_stripes：列方向常量、横向周期跳变，相邻像素（Sub 的依据）
  在条带边缘突变，而上下像素（Up 的依据）完全相同；
- 横向缓变 horizontal_gradient：每行内容相同、沿 x 缓慢线性变化，
  Sub 残差接近常量、Up 残差几乎全 0；
- 随机纹理 random：独立同分布噪声，任何局部预测都没有信息优势。
"""

from __future__ import annotations

import os
import random

from PIL import Image


def _save(img: Image.Image, path: str, level: int = 6) -> str:
    # Pillow 导出：默认逐行自适应滤波 + 指定 deflate 级别，作为「默认导出」基线
    img.save(path, format="PNG", compress_level=level, optimize=False)
    return path


def make_vertical_stripes(path: str, level: int = 6) -> str:
    w, h = 96, 96
    img = Image.new("L", (w, h))
    for x in range(w):
        value = 0 if (x // 8) % 2 == 0 else 255  # 8 像素宽的黑白竖条
        for y in range(h):
            img.putpixel((x, y), value)
    return _save(img, path, level)


def make_horizontal_gradient(path: str, level: int = 6) -> str:
    w, h = 96, 96
    img = Image.new("L", (w, h))
    for y in range(h):
        for x in range(w):
            img.putpixel((x, y), (x * 255) // (w - 1))  # 沿 x 缓变，每行一致
    return _save(img, path, level)


def make_random(path: str, level: int = 6, seed: int = 16335) -> str:
    w, h = 96, 96
    rng = random.Random(seed)
    img = Image.new("L", (w, h))
    img.putdata([rng.randrange(256) for _ in range(w * h)])
    return _save(img, path, level)


def make_all(out_dir: str, level: int = 6) -> dict[str, str]:
    os.makedirs(out_dir, exist_ok=True)
    paths = {
        "vertical_stripes": make_vertical_stripes(
            os.path.join(out_dir, "vertical_stripes.png"), level
        ),
        "horizontal_gradient": make_horizontal_gradient(
            os.path.join(out_dir, "horizontal_gradient.png"), level
        ),
        "random": make_random(os.path.join(out_dir, "random.png"), level),
    }
    return paths
