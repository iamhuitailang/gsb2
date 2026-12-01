"""本地双声道 16-bit PCM WAV 读写。

内部统一使用 int16 样本数组 (N, 2), 这样"未选中样本逐样本一致"可以直接用
``np.array_equal`` 验证, 不经过浮点往返。
"""
from __future__ import annotations

import wave
from pathlib import Path

import numpy as np

# 磁盘上统一写小端 16-bit PCM。
PCM_DTYPE = np.dtype("<i2")


def read_wav_int16(path: str | Path) -> tuple[int, np.ndarray]:
    """读取 WAV, 返回 (采样率, int16 数组 shape=(帧数, 2))。

    单声道文件会被复制成左右相同的双声道; 本试验生成与使用的素材均为双声道。
    """
    path = Path(path)
    with wave.open(str(path), "rb") as w:
        n_channels = w.getnchannels()
        sampwidth = w.getsampwidth()
        sample_rate = w.getframerate()
        n_frames = w.getnframes()
        raw = w.readframes(n_frames)

    if sampwidth != 2:
        raise ValueError(f"只支持 16-bit PCM WAV: {path} 是 {sampwidth * 8}-bit")

    x = np.frombuffer(raw, dtype=PCM_DTYPE).astype(np.int16).copy()
    if n_channels == 2:
        x = x.reshape(n_frames, 2)
    elif n_channels == 1:
        x = np.repeat(x.reshape(n_frames, 1), 2, axis=1)
    else:
        raise ValueError(f"不支持的声道数 {n_channels}: {path}")

    return int(sample_rate), x


def write_wav_int16(path: str | Path, sample_rate: int, x: np.ndarray) -> Path:
    """写成双声道 16-bit WAV。

    接受两种输入:
    - int16 (或其他整型): 视为已经在 PCM 量程 (-32768..32767), 直接写;
    - 浮点: 视为归一化到 [-1, 1], 乘 32767 后四舍五入并削波。
    """
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)

    arr = np.asarray(x)
    if arr.ndim == 1:
        arr = np.stack([arr, arr], axis=1)
    if arr.ndim != 2 or arr.shape[1] != 2:
        raise ValueError(f"音频数组必须是 (N, 2) 双声道, 实际 shape={arr.shape}")

    if np.issubdtype(arr.dtype, np.floating):
        # 标准 PCM 换算: ×32768 后四舍五入, 正满幅削到 32767, 负满幅到 -32768。
        pcm_int = np.clip(np.rint(arr * 32768.0), -32768, 32767).astype(np.int16)
    else:
        pcm_int = np.clip(arr, -32768, 32767).astype(np.int16)

    pcm = np.ascontiguousarray(pcm_int).astype(PCM_DTYPE, copy=False)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(int(sample_rate))
        w.writeframes(pcm.tobytes())
    return path


def int16_to_float(x: np.ndarray) -> np.ndarray:
    """int16 样本 -> 浮点(仍以 int16 量程计, 便于混音后精确 round 回去)。"""
    return x.astype(np.float64)
