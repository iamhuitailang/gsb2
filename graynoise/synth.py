"""已知规律的合成带噪灰阶板(自检数据)。

生成两组同机位合成图, 用于核对分析管线的方向与拟合偏差:
- 两组灰块标称灰度完全一致(平均灰度相同);
- 暗部底噪 floor 相同, 亮部噪声增长率 slope 不同(组 B 更"噪");
- 每帧带缓慢照度不均(平面+二次曲面)与轻微增益闪烁, 验证底色不被当噪声;
- 组 B 第 7 帧整体右移 1 像素, 验证位移质检;
- 最亮灰块接近 16-bit 饱和, 验证饱和质检;
- 固定随机种子, 重复运行逐字节可复现。

噪声模型与 stats.fit_noise_curve 对应: 方差 σ² = floor + slope × μ。
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image

from .config import AnalysisConfig, Exclusions, Group, Patch

# 11 级灰块的标称灰度(16-bit), 最亮一级刻意逼近饱和并削顶
DEFAULT_LEVELS = (2500, 6000, 10000, 16000, 23000, 31000, 40000, 49000, 57000, 61000, 64800)
BIT16_MAX = 65535


@dataclass
class SynthSpec:
    levels: tuple[int, ...]
    floor_std: float          # 暗部底噪(标准差, 灰度级)
    slope_a: float            # 组 A 的方差-亮度斜率
    slope_b: float            # 组 B 的方差-亮度斜率(更大)
    gain_sigma: float         # 帧间增益闪烁的相对标准差
    n_frames: int
    height: int
    width: int
    patch_h: int
    patch_w: int
    margin: int
    gap: int
    seed: int


DEFAULT_SPEC = SynthSpec(
    levels=DEFAULT_LEVELS,
    floor_std=12.0,
    slope_a=0.020,
    slope_b=0.080,
    gain_sigma=0.0004,
    n_frames=8,
    height=260,
    width=1420,
    patch_h=180,
    patch_w=100,
    margin=40,
    gap=20,
    seed=20261129,
)


def _patch_rects(spec: SynthSpec) -> list[tuple[int, int, int, int]]:
    rects = []
    for i in range(len(spec.levels)):
        x0 = spec.margin + i * (spec.patch_w + spec.gap)
        y0 = spec.margin
        rects.append((x0, y0, x0 + spec.patch_w, y0 + spec.patch_h))
    last_x1 = spec.margin + len(spec.levels) * (spec.patch_w + spec.gap) - spec.gap
    if last_x1 > spec.width - spec.margin:
        raise ValueError("灰块总宽度超出画面, 请调小 patch_w/gap 或增大 width")
    return rects


def _shading_field(spec: SynthSpec, frame_idx: int) -> np.ndarray:
    """缓慢照度不均: 平面倾斜 + 二次暗角, 帧间只有极轻微变化。"""
    h, w = spec.height, spec.width
    ys, xs = np.meshgrid(
        np.linspace(-1, 1, h), np.linspace(-1, 1, w), indexing="ij"
    )
    base = 120.0 * xs + 90.0 * ys + 60.0 * (xs ** 2 + ys ** 2)
    drift = 8.0 * frame_idx * (xs + 0.5 * ys)
    return base + drift


def _rng_for(seed: int, *path: int) -> np.random.Generator:
    return np.random.default_rng(np.random.SeedSequence(seed, spawn_key=path))


def render_group(
    spec: SynthSpec,
    slope: float,
    group_seed_key: int,
    shifted_frame: int | None = None,
    shift_px: int = 1,
) -> np.ndarray:
    """渲染一组图, 返回 uint16 数组, 形状 (n_frames, h, w)。"""
    rects = _patch_rects(spec)
    base_plate = np.zeros((spec.height, spec.width), dtype=np.float64)
    for level, (x0, y0, x1, y1) in zip(spec.levels, rects):
        base_plate[y0:y1, x0:x1] = float(level)

    noise_rng = _rng_for(spec.seed, group_seed_key, 1)
    gain_rng = _rng_for(spec.seed, group_seed_key, 2)
    floor_var = spec.floor_std ** 2
    frames = np.zeros((spec.n_frames, spec.height, spec.width), dtype=np.float64)

    for fi in range(spec.n_frames):
        gain = 1.0 + gain_rng.normal(0.0, spec.gain_sigma)  # 帧间轻微增益闪烁
        plate = base_plate * gain + _shading_field(spec, fi)
        # 方差 = floor_var + slope * μ, 逐像素独立高斯噪声
        sigma = np.sqrt(np.maximum(floor_var + slope * plate, 0.0))
        noisy = plate + noise_rng.normal(0.0, 1.0, plate.shape) * sigma
        if shifted_frame is not None and fi == shifted_frame:
            # 整体右移 shift_px 像素, 边界用边缘值填充
            noisy = np.roll(noisy, shift_px, axis=1)
            noisy[:, :shift_px] = noisy[:, shift_px:shift_px + 1]
        frames[fi] = noisy

    return np.clip(np.rint(frames), 0, BIT16_MAX).astype(np.uint16)


def build_synthetic_dataset(
    out_dir: str | Path,
    spec: SynthSpec = DEFAULT_SPEC,
) -> dict:
    """生成两组合成图、配套分析配置与真值说明。

    目录结构:
      out_dir/synth_a/frame_00.png ...
      out_dir/synth_b/...
      out_dir/synth_config.json
      out_dir/synth_truth.json
    """
    out = Path(out_dir)
    dir_a = out / "synth_a"
    dir_b = out / "synth_b"
    dir_a.mkdir(parents=True, exist_ok=False)
    dir_b.mkdir(parents=True, exist_ok=False)

    # 组 B 第 7 帧(index=6)右移 1px
    group_a = render_group(spec, spec.slope_a, group_seed_key=11)
    group_b = render_group(
        spec, spec.slope_b, group_seed_key=22, shifted_frame=6, shift_px=1
    )

    for fi in range(spec.n_frames):
        Image.fromarray(group_a[fi]).save(dir_a / f"frame_{fi:02d}.png")
        Image.fromarray(group_b[fi]).save(dir_b / f"frame_{fi:02d}.png")

    rects = _patch_rects(spec)
    patches = [
        Patch(name=f"patch_{i:02d}", x0=x0, y0=y0, x1=x1, y1=y1, nominal=float(level))
        for i, (level, (x0, y0, x1, y1)) in enumerate(zip(spec.levels, rects))
    ]
    config = AnalysisConfig(
        patches=patches,
        groups=[
            Group(name="A_细颗粒", image_dir=str(dir_a), pattern="*.png"),
            Group(name="B_亮部噪", image_dir=str(dir_b), pattern="*.png"),
        ],
        exclusions=Exclusions(),
        shading_degree=2,
        sat_level=64500,
        sat_frac=0.01,
        shift_tol=0.5,
        output_root=str(out / "runs"),
    )
    config.save(out / "synth_config.json")

    truth = {
        "model": "sigma^2 = floor_var + slope * mean_level",
        "floor_std": spec.floor_std,
        "floor_var": floor_var_truth(spec),
        "slopes": {
            "A_细颗粒": spec.slope_a,
            "B_亮部噪": spec.slope_b,
        },
        "levels": list(spec.levels),
        "shifted_frame": {"group": "B_亮部噪", "frame": "frame_06.png", "dx_px": 1},
        "near_saturated_patch": "patch_10",
        "seed": spec.seed,
        "note": "两组暗部底噪相同, 组 B 亮部噪声增长率为组 A 的 4 倍",
    }
    import json
    (out / "synth_truth.json").write_text(
        json.dumps(truth, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    return {"config": config, "truth": truth, "dir_a": dir_a, "dir_b": dir_b}


def floor_var_truth(spec: SynthSpec) -> float:
    return spec.floor_std ** 2
