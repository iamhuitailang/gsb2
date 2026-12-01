"""质检核心：ffprobe 探测、黑屏/静止帧/静音检测、区间合并、缩略图。

只依赖 ffmpeg / ffprobe 命令行，供 server.py 与 tools/check_samples.py 共用。
"""
import hashlib
import json
import os
import re
import subprocess

VIDEO_EXTS = {".mp4", ".mov", ".mkv", ".avi", ".m4v", ".webm", ".ts", ".mpg", ".mpeg", ".flv"}

DEFAULT_PARAMS = {
    "black": {"min_duration": 0.5, "pixel_thresh": 0.10},   # 连续黑画面：最短时长(s) / 黑像素阈值
    "freeze": {"min_duration": 1.0, "noise": 0.001},        # 静止帧：最短时长(s) / 噪声容限
    "silence": {"min_duration": 1.5, "noise_db": -45},      # 静音：最短时长(s) / 噪声门限(dB)
    "merge_gap": 0.3,                                       # 间隔小于该值的同类异常合并为一个区间(s)
}

RE_BLACK = re.compile(r"black_start:\s*([-\d.]+)\s+black_end:\s*([-\d.]+)")
RE_FREEZE_START = re.compile(r"freeze_start:\s*([-\d.]+)")
RE_FREEZE_END = re.compile(r"freeze_end:\s*([-\d.]+)")
RE_SIL_START = re.compile(r"silence_start:\s*([-\d.]+)")
RE_SIL_END = re.compile(r"silence_end:\s*([-\d.]+)")


def is_video(name):
    return os.path.splitext(name)[1].lower() in VIDEO_EXTS


def file_id_for(path):
    return hashlib.sha1(os.path.abspath(path).encode("utf-8")).hexdigest()[:12]


def _run(cmd, timeout=600):
    return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)


def probe(path):
    """返回 {duration, has_audio, channels, channel_layout, width, height}；文件损坏返回 None。"""
    try:
        p = _run(["ffprobe", "-v", "error", "-print_format", "json",
                  "-show_format", "-show_streams", path], timeout=60)
    except Exception:
        return None
    if p.returncode != 0:
        return None
    try:
        info = json.loads(p.stdout or "{}")
    except json.JSONDecodeError:
        return None
    duration = None
    try:
        duration = float(info.get("format", {}).get("duration"))
    except (TypeError, ValueError):
        pass
    vstream, astream = None, None
    for s in info.get("streams", []):
        if s.get("codec_type") == "video" and vstream is None:
            vstream = s
        elif s.get("codec_type") == "audio" and astream is None:
            astream = s
    if vstream is None or duration is None:
        return None
    return {
        "duration": round(duration, 3),
        "has_audio": astream is not None,
        "channels": (astream or {}).get("channels", 0),
        "channel_layout": (astream or {}).get("channel_layout", ""),
        "width": vstream.get("width", 0),
        "height": vstream.get("height", 0),
    }


def _parse_pairs(stderr, re_start, re_end, duration):
    """把 start/end 日志配成区间；末尾未闭合的区间按片长截断。"""
    starts = [float(m) for m in re_start.findall(stderr)]
    ends = [float(m) for m in re_end.findall(stderr)]
    out = []
    for i, s in enumerate(starts):
        e = ends[i] if i < len(ends) else duration
        if e > s:
            out.append([round(s, 3), round(min(e, duration), 3)])
    return out


def merge_intervals(intervals, gap):
    """排序后把间距小于 gap 的相邻区间合并，避免逐帧/逐段刷屏。"""
    out = []
    for s, e in sorted(intervals):
        if out and s - out[-1][1] <= gap:
            out[-1][1] = max(out[-1][1], e)
        else:
            out.append([s, e])
    return out


def detect(path, params, meta):
    """对单个文件跑黑屏/静止/静音检测。

    返回 (intervals, errors)。画面与声音分两次 pass，某一项失败不影响另一项。
    errors: {"video": "...", "audio": "..." | "no_audio_stream"}
    """
    intervals = {"black": [], "freeze": [], "silence": []}
    errors = {}
    duration = meta["duration"]
    gap = float(params.get("merge_gap", 0.3))

    vf = "blackdetect=d={}:pix_th={},freezedetect=n={}:d={}".format(
        params["black"]["min_duration"], params["black"]["pixel_thresh"],
        params["freeze"]["noise"], params["freeze"]["min_duration"])
    try:
        p = _run(["ffmpeg", "-hide_banner", "-nostdin", "-nostats", "-i", path,
                  "-vf", vf, "-an", "-f", "null", "-"])
        if p.returncode != 0:
            errors["video"] = (p.stderr or "")[-500:]
        else:
            intervals["black"] = [[float(a), float(b)] for a, b in RE_BLACK.findall(p.stderr)]
            intervals["freeze"] = _parse_pairs(p.stderr, RE_FREEZE_START, RE_FREEZE_END, duration)
    except Exception as exc:
        errors["video"] = str(exc)

    if meta["has_audio"]:
        af = "silencedetect=n={}dB:d={}".format(
            params["silence"]["noise_db"], params["silence"]["min_duration"])
        try:
            p = _run(["ffmpeg", "-hide_banner", "-nostdin", "-nostats", "-i", path,
                      "-vn", "-af", af, "-f", "null", "-"])
            if p.returncode != 0:
                errors["audio"] = (p.stderr or "")[-500:]
            else:
                intervals["silence"] = _parse_pairs(p.stderr, RE_SIL_START, RE_SIL_END, duration)
        except Exception as exc:
            errors["audio"] = str(exc)
    else:
        errors["audio"] = "no_audio_stream"

    for kind in intervals:
        intervals[kind] = merge_intervals(
            [[s, e] for s, e in intervals[kind] if e - s > 0.01 and e <= duration + 0.5], gap)
    return intervals, errors


def make_thumb(path, t, out_path, width=320):
    """在 t 秒处截一帧作为问题区间的预览缩略图。"""
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    p = _run(["ffmpeg", "-y", "-hide_banner", "-nostdin", "-loglevel", "error",
              "-ss", f"{t:.3f}", "-i", path, "-frames:v", "1",
              "-vf", f"scale={width}:-2", out_path], timeout=60)
    return p.returncode == 0 and os.path.exists(out_path)
