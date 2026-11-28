"""规范化导出: 全画面重采样到显示尺寸, SAR 标记改写为 1:1。

关键约束(需求 3):
- 宽高两个方向各自按显示几何独立缩放, 整张画面所有像素参与, 不做任何裁剪;
- 不用"拉错另一条边"的方式凑偶数——取整只发生在目标尺寸层面,
  缩放比由 ffmpeg scale 直接映射源全幅到目标全幅;
- 输出显式写入 setsar=1, 保证任何播放器都按方形像素显示。
"""

from __future__ import annotations

import subprocess
from pathlib import Path

from .geometry import Geometry, NormalizePlan, plan_normalize


def build_filter(plan: NormalizePlan) -> str:
    """构造 ffmpeg 滤镜链。

    scale 把源帧的完整 WxH 映射到 out_w x out_h(隐式全幅, 无 crop);
    随后只用 setsar=1 显式声明方形像素。不使用 setdar: 当 scale 未实际改变
    尺寸时, setdar 会让编码器按 DAR 反推出 9213:9211 之类的非单位 SAR,
    反而破坏"输出必须是显式 1:1"的要求。方形像素下 DAR 由 W/H 自然决定。
    """
    return (
        f"scale=width={plan.out_width}:height={plan.out_height}"
        f":flags=lanczos,setsar=1/1"
    )


def normalize(
    src: str | Path,
    dst: str | Path,
    geom: Geometry | None = None,
    crf: int = 16,
) -> NormalizePlan:
    """把任意 SAR 的视频导出为方形像素视频, 返回取整方案(含误差报告)。"""
    from .probe import probe  # 局部导入避免循环依赖

    src, dst = Path(src), Path(dst)
    dst.parent.mkdir(parents=True, exist_ok=True)

    if geom is None:
        geom = probe(src)["geometry"]
    plan = plan_normalize(geom)

    cmd = [
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        "-i", str(src),
        "-vf", build_filter(plan),
        "-c:v", "libx264", "-preset", "medium", "-crf", str(crf),
        "-pix_fmt", "yuv420p",
        "-movflags", "+faststart",
        str(dst),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        raise RuntimeError(f"规范化失败 {src} -> {dst}: {proc.stderr.strip()}")
    return plan
