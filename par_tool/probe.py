"""ffprobe 封装: 读取像素尺寸、SAR 标记、帧数、帧率等流信息。"""

from __future__ import annotations

import fractions
import json
import subprocess
from pathlib import Path

from .geometry import DEFAULT_SAR, Geometry

# ffprobe 在 SAR 缺失/未指定时给出的取值。
_SAR_MISSING_TOKENS = {"0:1", "0/1", "unknown", "n/a", ""}


def _run_ffprobe(path: Path) -> dict:
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_streams",
        "-show_format",
        "-print_format",
        "json",
        str(path),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        raise RuntimeError(f"ffprobe 失败({path}): {proc.stderr.strip()}")
    return json.loads(proc.stdout)


def _parse_ratio(token: str | None) -> fractions.Fraction | None:
    """解析 ffprobe 的 sample_aspect_ratio 字段; 缺失返回 None。"""
    if token is None:
        return None
    token = token.strip().lower()
    if token in _SAR_MISSING_TOKENS:
        return None
    for sep in (":", "/"):
        if sep in token:
            num, den = token.split(sep, 1)
            num, den = int(num), int(den)
            if num == 0 or den == 0:
                return None
            return fractions.Fraction(num, den)
    val = float(token)
    if val == 0:
        return None
    return fractions.Fraction(val).limit_denominator(10_000_000)


def probe(path: str | Path) -> dict:
    """探测视频文件, 返回含几何信息与原始流字段的字典。"""
    path = Path(path)
    data = _run_ffprobe(path)
    streams = data.get("streams", [])
    if not streams:
        raise RuntimeError(f"未找到视频流: {path}")
    st = streams[0]

    width = int(st["width"])
    height = int(st["height"])
    sar_raw = st.get("sample_aspect_ratio")
    sar = _parse_ratio(sar_raw)
    sar_source = "stream" if sar is not None else "default"

    geom = Geometry(
        width=width,
        height=height,
        sar=sar,
        sar_source=sar_source,
        default_sar=DEFAULT_SAR,
    )

    nb_frames = st.get("nb_frames")
    # 某些容器(如裸 H.264)不写 nb_frames, 回退到 format 级字段或 r_frame_rate 估算。
    if nb_frames is None:
        nb_frames = data.get("format", {}).get("nb_frames")
    frame_count = int(nb_frames) if nb_frames and str(nb_frames).isdigit() else None

    fps = None
    rate = st.get("avg_frame_rate") or st.get("r_frame_rate")
    if rate and rate != "0/0":
        a, b = rate.split("/")
        if int(b) != 0:
            fps = int(a) / int(b)

    return {
        "path": str(path),
        "codec": st.get("codec_name"),
        "geometry": geom,
        "sar_raw": sar_raw,
        "dar_raw": st.get("display_aspect_ratio"),
        "frame_count": frame_count,
        "fps": fps,
        "pix_fmt": st.get("pix_fmt"),
        "duration": float(data["format"]["duration"]) if data.get("format", {}).get("duration") else None,
        "stream": st,
    }


def format_report(info: dict) -> str:
    """把 probe 结果渲染成需求 1 要求的文字报告。"""
    g: Geometry = info["geometry"]
    lines = [
        f"文件: {info['path']}",
        f"编码: {info['codec']}  像素格式: {info['pix_fmt']}",
        f"像素尺寸(存储): {g.width} x {g.height}",
    ]
    if g.sar is None:
        lines.append(
            f"单像素宽高比 SAR: 缺失(ffprobe 原始值={info['sar_raw']!r}); "
            f"采用默认值 {g.default_sar.numerator}:{g.default_sar.denominator}(方形像素)"
        )
    else:
        lines.append(f"单像素宽高比 SAR: {g.sar.numerator}:{g.sar.denominator} (流内显式标记)")
    lines.append(
        f"显示尺寸(按 SAR 计算): {g.display_width_exact:.4f} x {g.display_height} "
        f"(显示宽 = {g.width} x {g.effective_sar})"
    )
    lines.append(f"声明 DAR: {info['dar_raw']}  计算 DAR: {g.display_dar}")
    if info["frame_count"] is not None:
        lines.append(f"帧数: {info['frame_count']}  帧率: {info['fps']}")
    return "\n".join(lines)
