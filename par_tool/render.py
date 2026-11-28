"""生成带圆、方格、运动标记和四边色标的测试短片。

所有图案先在"显示坐标系"中绘制(方形像素), 再用 PIL 横向挤压到存储像素
尺寸, 模拟非方形像素摄影机的采集结果; 最后由 ffmpeg 写入 SAR 标记。
因此: 显示空间里的圆, 在存储帧中是椭圆, 规范化回方形像素后应重新变圆。
"""

from __future__ import annotations

import fractions
import subprocess
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

# ---- 图案配色(显示空间) ----
BG = (32, 32, 32)
GRID = (96, 96, 96)
CIRCLE = (0, 205, 255)       # 青色圆
MARKER = (230, 45, 45)       # 红色运动方块
BAR_TOP = (0, 200, 0)        # 上边: 绿
BAR_BOTTOM = (40, 90, 255)   # 下边: 蓝
BAR_LEFT = (255, 220, 0)     # 左边: 黄
BAR_RIGHT = (255, 0, 220)    # 右边: 品红
GRID_STEP = 40               # 显示空间方格边长(px)
GRID_WIDTH = 2               # 网格线宽
BAR_THICK = 6                # 四边色标厚度(显示 px)
MARKER_SIZE = 14
CIRCLE_RADIUS = 48
CIRCLE_WIDTH = 3
FPS = 12
FRAME_COUNT = 12


@dataclass
class SampleSpec:
    """一条测试短片的规格。"""

    name: str
    storage_width: int                    # 存储像素宽 W
    storage_height: int                   # 存储像素高 H
    sar: fractions.Fraction               # 单像素宽高比
    marked: bool                          # 是否在文件中写入 SAR 标记
    frame_count: int = FRAME_COUNT

    @property
    def display_width(self) -> float:
        """SAR 声明的显示宽, 可以是小数(取整误差样例正是利用这一点)。"""
        return self.storage_width * float(self.sar)

    @property
    def display_height(self) -> int:
        return self.storage_height

    @property
    def artwork_size(self) -> tuple[int, int]:
        """作画用的整数超采样画布尺寸, 画幅比与 SAR 声明的显示画幅严格一致。

        画布 = (W*sar_num, H*sar_den), 再整体压到 (W, H) 即模拟非方形像素采集;
        这样即使 W*SAR 不是整数, 圆和方格也定义在完整的整数坐标系中。
        """
        return (
            self.storage_width * self.sar.numerator,
            self.storage_height * self.sar.denominator,
        )


def marker_position(frame_idx: int, count: int, disp_w: int, disp_h: int) -> tuple[float, float]:
    """运动标记在显示坐标系中的左上角位置(对角线匀速运动)。"""
    t = frame_idx / max(1, count - 1)
    margin = 16.0
    x0 = y0 = margin
    x1 = disp_w - margin - MARKER_SIZE
    y1 = disp_h - margin - MARKER_SIZE
    return (x0 + (x1 - x0) * t, y0 + (y1 - y0) * t)


def _draw_display_frame(disp_w: int, disp_h: int, frame_idx: int, count: int) -> Image.Image:
    """在方形像素的显示坐标系中绘制一帧。"""
    img = Image.new("RGB", (disp_w, disp_h), BG)
    d = ImageDraw.Draw(img)

    # 方格: 显示空间中的正方形网格, 规范化后每个格子仍应为正方形。
    for x in range(0, disp_w, GRID_STEP):
        d.line([(x, 0), (x, disp_h)], fill=GRID, width=GRID_WIDTH)
    for y in range(0, disp_h, GRID_STEP):
        d.line([(0, y), (disp_w, y)], fill=GRID, width=GRID_WIDTH)

    # 圆: 圆心固定, 显示空间中是正圆。
    cx, cy = disp_w / 2, disp_h / 2
    r = CIRCLE_RADIUS
    d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=CIRCLE, width=CIRCLE_WIDTH)

    # 运动标记。
    mx, my = marker_position(frame_idx, count, disp_w, disp_h)
    d.rectangle([mx, my, mx + MARKER_SIZE, my + MARKER_SIZE], fill=MARKER)

    # 四边色标: 规范化后若被裁边, 对应颜色会缺失。
    for t in range(BAR_THICK):
        d.line([(0, t), (disp_w - 1, t)], fill=BAR_TOP)
        d.line([(0, disp_h - 1 - t), (disp_w - 1, disp_h - 1 - t)], fill=BAR_BOTTOM)
        d.line([(t, 0), (t, disp_h - 1)], fill=BAR_LEFT)
        d.line([(disp_w - 1 - t, 0), (disp_w - 1 - t, disp_h - 1)], fill=BAR_RIGHT)
    return img


def render_sample(spec: SampleSpec, out_path: str | Path) -> Path:
    """按规格渲染并编码一条短片(存储像素可能为非方形)。"""
    out_path = Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    art_w, art_h = spec.artwork_size

    cmd = [
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-f", "rawvideo", "-pix_fmt", "rgb24",
        "-s", f"{spec.storage_width}x{spec.storage_height}",
        "-framerate", str(FPS),
        "-i", "-",
        "-c:v", "libx264", "-preset", "medium", "-crf", "16",
        "-pix_fmt", "yuv420p",
    ]
    if spec.marked:
        cmd += ["-vf", f"setsar={spec.sar.numerator}/{spec.sar.denominator}"]
    else:
        # setsar=0 => 不写入任何 SAR/pasp 标记, 播放器应回退到方形像素假设。
        cmd += ["-vf", "setsar=0"]
    cmd += ["-movflags", "+faststart", str(out_path)]

    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE)
    assert proc.stdin is not None
    try:
        for i in range(spec.frame_count):
            frame = _draw_display_frame(art_w, art_h, i, spec.frame_count)
            # 作画帧 -> 存储帧: 全画面重采样, 等价于非方形像素采集;
            # 画布与目标画幅比一致, 故两个方向各自缩放、不裁剪任何像素。
            storage = frame.resize(
                (spec.storage_width, spec.storage_height), Image.Resampling.LANCZOS
            )
            proc.stdin.write(np.asarray(storage, dtype=np.uint8).tobytes())
        proc.stdin.close()
    except BrokenPipeError:
        pass
    stderr = proc.stderr.read().decode() if proc.stderr else ""
    rc = proc.wait()
    if rc != 0:
        raise RuntimeError(f"ffmpeg 编码失败 {out_path}: {stderr}")
    return out_path


# 三组比例: 1:1、整数展开的非 1:1、展开后非整数的非 1:1(取整误差样例)。
# 尺寸选得足够大, 使压窄后的细线/色标在 H.264 压缩后仍可被像素检测还原。
DEFAULT_SPECS: list[SampleSpec] = [
    SampleSpec("square_marked", 320, 240, fractions.Fraction(1, 1), True),
    SampleSpec("square_unmarked", 320, 240, fractions.Fraction(1, 1), False),
    SampleSpec("anamorphic43_marked", 288, 240, fractions.Fraction(4, 3), True),
    SampleSpec("anamorphic43_unmarked", 288, 240, fractions.Fraction(4, 3), False),
    # 存储宽 302(偶数, 兼容 yuv420p): 302 * 4/3 = 402.666... 非整数
    # => 规范化输出宽取偶 402(402.667 向下靠到最近偶数), 宽方向偏差 -0.667px,
    #    实际 DAR 相对目标 DAR 误差 0.1656%(半个输出像素量级, 即偶数取整的固有上限)。
    SampleSpec("fractional_marked", 302, 222, fractions.Fraction(4, 3), True),
    SampleSpec("fractional_unmarked", 302, 222, fractions.Fraction(4, 3), False),
]
