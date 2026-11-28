"""质检: 饱和/裁切检测与帧间位移检测。

两类不可信样本:
1. 接近饱和: 灰块内到达高位灰度级的像素占比超标, 噪声被削顶, 方差失真;
2. 帧间挪位: 某一帧相对参考帧平移了像素级位移, 采样框对不上物理灰块,
   跨帧均值/波动都会被错位污染。位移用 FFT 相位相关估计, 带亚像素细化。
"""

from __future__ import annotations

import numpy as np

from .config import Patch
from .io_images import Frame


# ---------------------------------------------------------------- 饱和/裁切

def effective_sat_level(block: np.ndarray, sat_level: float) -> float:
    """把配置的饱和阈值映射到当前图像位深。

    配置阈值默认按 16-bit(满量程 65535)给出。对 8-bit 图, 若阈值超出该
    dtype 满量程, 按比例缩放到本图位深(64500/65535 ≈ 0.984 → 8-bit 下
    ≈251), 使"接近饱和"的判定在不同位深下语义一致。
    """
    if not np.issubdtype(block.dtype, np.integer):
        return float(sat_level)
    dtype_max = float(np.iinfo(block.dtype).max)
    if sat_level <= dtype_max:
        return float(sat_level)
    return sat_level / 65535.0 * dtype_max


def patch_clip_stats(block: np.ndarray, sat_level: float) -> dict:
    """块内高/低裁切像素占比。低位裁切一并报告, 暗部死黑同样不可信。"""
    values = block.astype(np.float64)
    high_level = effective_sat_level(block, sat_level)
    return {
        "sat_frac": float(np.mean(values >= high_level)),
        "sat_threshold": high_level,
        "clip_low_frac": float(np.mean(values <= 0.5)),
        "max_value": float(values.max()),
        "min_value": float(values.min()),
    }


def mark_saturation(
    frames: list[Frame],
    patches: list[Patch],
    sat_level: float,
    sat_frac: float,
) -> dict:
    """返回 saturated[frame_idx][patch_name] = True/False 及明细。"""
    saturated: dict[int, dict[str, bool]] = {}
    details: dict[str, dict] = {}
    for fi, frame in enumerate(frames):
        saturated[fi] = {}
        for patch in patches:
            block = frame.data[patch.y0:patch.y1, patch.x0:patch.x1]
            info = patch_clip_stats(block, sat_level)
            saturated[fi][patch.name] = info["sat_frac"] >= sat_frac
            details.setdefault(patch.name, []).append(
                {"frame": frame.path.name, **info}
            )
    return {"saturated": saturated, "details": details}


# ---------------------------------------------------------------- 帧间位移

def _gaussian_window(shape: tuple[int, int]) -> np.ndarray:
    """汉宁窗, 抑制图像边界对相位相关的影响。"""
    h, w = shape
    wy = np.hanning(h) if h > 1 else np.ones(h)
    wx = np.hanning(w) if w > 1 else np.ones(w)
    return np.outer(wy, wx)


def phase_shift(
    ref: np.ndarray,
    mov: np.ndarray,
    window: np.ndarray | None = None,
) -> tuple[float, float, float]:
    """FFT 相位相关估计 mov 相对 ref 的平移 (dy, dx) 与相关峰强度。

    约定: mov 相对 ref 向下/向右平移时 dy/dx 为正(与 np.roll 同方向)。
    峰坐标给出整数位移, 再用峰邻域做抛物线细化得到亚像素位移。
    相关峰强度 ∈ [0, 1], 越接近 1 越可信; 低纹理图会明显偏低。
    """
    a = ref.astype(np.float64)
    b = mov.astype(np.float64)
    if window is None:
        window = _gaussian_window(a.shape)
    fa = np.fft.fft2(a * window)
    fb = np.fft.fft2(b * window)
    # R = F(mov)·conj(F(ref)) 的峰在 mov 相对 ref 的位移处
    cross = fb * np.conj(fa)
    denom = np.abs(cross)
    denom[denom == 0] = 1e-12
    corr = np.fft.ifft2(cross / denom).real
    peak = np.unravel_index(np.argmax(corr), corr.shape)
    strength = float(corr[peak])

    def refine(idx: int, size: int, axis: int) -> float:
        # 沿指定轴取峰点及左右邻点(另一轴固定在峰坐标)
        peak_coord = [peak[0], peak[1]]

        def value(at: int) -> float:
            coord = peak_coord.copy()
            coord[axis] = at % size
            return float(corr[tuple(coord)])

        left = value(idx - 1)
        center = value(idx)
        right = value(idx + 1)
        denom_p = left - 2.0 * center + right
        if denom_p == 0:
            return float(idx)
        delta = 0.5 * (left - right) / denom_p
        return float(idx) + float(np.clip(delta, -1.0, 1.0))

    py = refine(peak[0], corr.shape[0], axis=0)
    px = refine(peak[1], corr.shape[1], axis=1)
    # 把 [0, n) 的峰坐标换算成有符号位移。
    # 相位相关峰在 k 处表示 mov = ref 平移 +k(向下/向右); 负位移绕回 n-|k|。
    dy = py if py <= corr.shape[0] / 2 else py - corr.shape[0]
    dx = px if px <= corr.shape[1] / 2 else px - corr.shape[1]
    return float(dy), float(dx), strength


def estimate_frame_shifts(
    frames: list[Frame],
    shift_tol: float,
) -> dict:
    """以首帧为参考估计每帧位移。"""
    ref = frames[0].data
    window = _gaussian_window(ref.shape)
    records = []
    for fi, frame in enumerate(frames):
        if fi == 0:
            dy, dx, strength = 0.0, 0.0, 1.0
        else:
            dy, dx, strength = phase_shift(ref, frame.data, window)
        magnitude = float(np.hypot(dy, dx))
        records.append({
            "frame_index": fi,
            "frame": frame.path.name,
            "dy": dy,
            "dx": dx,
            "shift_mag": magnitude,
            "peak_strength": strength,
            "shift_flag": magnitude > float(shift_tol),
        })
    return {
        "reference_frame": frames[0].path.name,
        "shift_tol": float(shift_tol),
        "records": records,
    }
