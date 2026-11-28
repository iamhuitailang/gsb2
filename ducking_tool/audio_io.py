"""音频解码、写出与电平计量。

约定：所有内部音频都用 float32、-1..1 范围、二维 shape=(n, channels)。

安全规则：
- 源文件只读，永远不会被改写；
- 写出时若目标路径已存在则报错或自动换名，绝不覆盖。

WAV 直接用标准库 wave 读取（含简单线性重采样），
其他容器/编码（mp3/m4a/aac/flac/ogg …）通过本机 ffmpeg 解码为 32bit float PCM。
"""

from __future__ import annotations

import os
import shutil
import subprocess
import wave
from dataclasses import dataclass

import numpy as np

WAV_EXTS = {".wav"}
PCM_SIZES = {1: np.uint8, 2: np.int16, 4: np.int32}


@dataclass
class Audio:
    """一段已载入内存的音频。"""

    samples: np.ndarray  # (n, channels) float32
    sr: int
    source_path: str
    name: str

    @property
    def channels(self) -> int:
        return int(self.samples.shape[1])

    @property
    def duration(self) -> float:
        return self.samples.shape[0] / self.sr


# ---------------------------------------------------------------- 解码

def _decode_wav(path: str) -> tuple[np.ndarray, int]:
    with wave.open(path, "rb") as w:
        nch, sw, sr, n, _ = (
            w.getnchannels(),
            w.getsampwidth(),
            w.getframerate(),
            w.getnframes(),
            w.getcomptype(),
        )
        if w.getcomptype() != "NONE":
            raise ValueError(f"暂不支持压缩 WAV: {w.getcomptype()}")
        raw = w.readframes(n)
    if sw not in PCM_SIZES:
        raise ValueError(f"不支持的 WAV 位宽: {sw * 8} bit")
    if sw == 1:  # 8bit WAV 是无符号
        data = (np.frombuffer(raw, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0
    else:
        dtype = PCM_SIZES[sw]
        data = np.frombuffer(raw, dtype=dtype).astype(np.float32) / float(
            np.iinfo(dtype).max
        )
    return data.reshape(-1, nch), sr


def _decode_ffmpeg(path: str) -> tuple[np.ndarray, int]:
    if shutil.which("ffmpeg") is None:
        raise RuntimeError(
            "该格式需要 ffmpeg 解码，但 PATH 中找不到 ffmpeg；"
            "可先转成 WAV，或安装 ffmpeg。"
        )
    # 先探采样率
    probe = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "a:0",
         "-show_entries", "stream=sample_rate,channels",
         "-of", "default=noprint_wrappers=1:nokey=1", path],
        capture_output=True, text=True, check=True,
    )
    lines = [x for x in probe.stdout.split() if x]
    sr = int(lines[0])
    nch = int(lines[1]) if len(lines) > 1 else 1
    proc = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", path, "-f", "f32le",
         "-ac", str(nch), "-ar", str(sr), "-"],
        capture_output=True, check=True,
    )
    data = np.frombuffer(proc.stdout, dtype=np.float32).copy()
    return data.reshape(-1, nch), sr


def resample_linear(x: np.ndarray, sr_in: int, sr_out: int) -> np.ndarray:
    """简单线性重采样（测试音块与本地工具用途足够，无第三方依赖）。"""
    if sr_in == sr_out or x.shape[0] == 0:
        return x.astype(np.float32, copy=True)
    n_out = int(round(x.shape[0] * sr_out / sr_in))
    t_out = np.arange(n_out, dtype=np.float64) * (sr_in / sr_out)
    i0 = np.floor(t_out).astype(np.int64)
    frac = (t_out - i0).astype(np.float32)
    i1 = np.minimum(i0 + 1, x.shape[0] - 1)
    i0 = np.minimum(i0, x.shape[0] - 1)
    return (x[i0] * (1.0 - frac)[:, None] + x[i1] * frac[:, None]).astype(np.float32)


def load_audio(path: str, target_sr: int | None = None) -> Audio:
    """载入音频。target_sr 给定时做线性重采样。源文件保持只读。"""
    path = os.path.abspath(os.path.expanduser(path))
    if not os.path.isfile(path):
        raise FileNotFoundError(path)
    ext = os.path.splitext(path)[1].lower()
    if ext in WAV_EXTS:
        samples, sr = _decode_wav(path)
    else:
        samples, sr = _decode_ffmpeg(path)
    if target_sr is not None and sr != target_sr:
        samples = resample_linear(samples, sr, target_sr)
        sr = target_sr
    # 去除 NaN/Inf，钳制范围
    samples = np.nan_to_num(samples, nan=0.0, posinf=1.0, neginf=-1.0)
    return Audio(samples=samples.astype(np.float32), sr=sr,
                 source_path=path, name=os.path.basename(path))


# ---------------------------------------------------------------- 计量与波形

def rms_db(samples: np.ndarray) -> float:
    """整段（或子段）RMS 电平，dBFS。静音返回 -120。"""
    if samples.size == 0:
        return -120.0
    rms = float(np.sqrt(np.mean(np.square(samples, dtype=np.float64))))
    if rms <= 1e-7:
        return -120.0
    return 20.0 * np.log10(rms)


def peak_db(samples: np.ndarray) -> float:
    if samples.size == 0:
        return -120.0
    p = float(np.max(np.abs(samples)))
    if p <= 1e-7:
        return -120.0
    return 20.0 * np.log10(p)


def downmix_mono(samples: np.ndarray) -> np.ndarray:
    if samples.shape[1] == 1:
        return samples[:, 0]
    return np.mean(samples, axis=1, dtype=np.float32)


def waveform_peaks(samples: np.ndarray, buckets: int = 1600) -> dict:
    """压缩成 min/max 包络点，供画布画波形；同时返回每桶 RMS(dB)。"""
    mono = downmix_mono(samples)
    n = mono.shape[0]
    buckets = max(64, min(buckets, max(64, n)))
    edges = np.linspace(0, n, buckets + 1, dtype=np.int64)
    mins, maxs, rmss = [], [], []
    for a, b in zip(edges[:-1], edges[1:]):
        chunk = mono[a:b]
        if chunk.size == 0:
            mins.append(0.0); maxs.append(0.0); rmss.append(-120.0)
            continue
        mins.append(float(np.min(chunk)))
        maxs.append(float(np.max(chunk)))
        rmss.append(rms_db(chunk[:, None] if chunk.ndim == 1 else chunk))
    return {"min": mins, "max": maxs, "rms_db": rmss, "buckets": buckets}


# ---------------------------------------------------------------- 写出

def unique_path(path: str) -> str:
    """若路径已存在，在文件名后追加 -1/-2…，绝不覆盖。"""
    if not os.path.exists(path):
        return path
    base, ext = os.path.splitext(path)
    i = 1
    while True:
        cand = f"{base}-{i}{ext}"
        if not os.path.exists(cand):
            return cand
        i += 1


def _pcm_int16(samples: np.ndarray) -> np.ndarray:
    return np.clip(np.round(samples * 32767.0), -32768, 32767).astype("<i2")


def write_wav(samples: np.ndarray, sr: int, path: str,
              overwrite: str = "rename") -> str:
    """写 16bit PCM WAV。

    overwrite:
      - "rename": 已存在则自动改名（默认，绝不覆盖）
      - "error":  已存在直接报错
      - "overwrite": 显式允许覆盖（UI/CLI 均不默认走这条）
    """
    if os.path.exists(path):
        if overwrite == "rename":
            path = unique_path(path)
        elif overwrite == "error":
            raise FileExistsError(path)
    os.makedirs(os.path.dirname(os.path.abspath(path)) or ".", exist_ok=True)
    pcm = _pcm_int16(np.asarray(samples, dtype=np.float32))
    with wave.open(path, "wb") as w:
        w.setnchannels(samples.shape[1])
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(pcm.tobytes())
    return path


def write_audio(samples: np.ndarray, sr: int, path: str,
                overwrite: str = "rename") -> str:
    """按扩展名决定容器；非 WAV 用 ffmpeg 编码。同样默认不覆盖。"""
    ext = os.path.splitext(path)[1].lower()
    if ext in WAV_EXTS:
        return write_wav(samples, sr, path, overwrite)
    if shutil.which("ffmpeg") is None:
        raise RuntimeError("写出该格式需要 ffmpeg，PATH 中未找到。")
    if os.path.exists(path):
        if overwrite == "rename":
            path = unique_path(path)
        elif overwrite == "error":
            raise FileExistsError(path)
    os.makedirs(os.path.dirname(os.path.abspath(path)) or ".", exist_ok=True)
    pcm = np.asarray(samples, dtype=np.float32).tobytes()
    subprocess.run(
        ["ffmpeg", "-y", "-f", "f32le", "-ar", str(sr),
         "-ac", str(samples.shape[1]), "-i", "-", path],
        input=pcm, capture_output=True, check=True,
    )
    return path
