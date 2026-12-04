"""导出：真正带 alpha 通道的 PNG、原图尺寸元数据、像素读数 CSV。"""

from __future__ import annotations

import csv
import json
from pathlib import Path
from typing import Any, Iterable

import numpy as np
from PIL import Image

from .compose import pack_rgba


def export_transparent_png(path: str | Path, out_rgb: np.ndarray,
                           alpha: np.ndarray) -> Path:
    """保存一张实际含透明通道的 PNG（alpha 来自最终规则后的结果）。"""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    rgba = pack_rgba(out_rgb, alpha)
    Image.fromarray(rgba, mode="RGBA").save(path, format="PNG", optimize=True)
    return path


def read_rgba(path: str | Path) -> np.ndarray:
    return np.asarray(Image.open(path).convert("RGBA"))


def write_metadata(path: str | Path, payload: dict[str, Any]) -> Path:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    return path


def write_readout_csv(path: str | Path, rows: Iterable[dict[str, Any]],
                      fieldnames: list[str] | None = None) -> Path:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    rows = list(rows)
    if fieldnames is None:
        fieldnames = list(rows[0].keys()) if rows else []
    with path.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)
    return path


def png_has_real_alpha(path: str | Path) -> tuple[bool, tuple[int, int], float]:
    """校验导出文件：模式 RGBA、尺寸、非全不透明像素比例。"""
    img = Image.open(path)
    has_alpha = img.mode in ("RGBA", "LA") or ("A" in img.getbands())
    rgba = img.convert("RGBA")
    arr = np.asarray(rgba)
    alpha = arr[..., 3]
    transparent_frac = float((alpha < 250).mean())
    return has_alpha, rgba.size, transparent_frac  # size = (w, h)
