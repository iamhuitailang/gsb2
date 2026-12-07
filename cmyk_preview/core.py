"""核心逻辑: 简化混色、墨量上限检测、两种降墨策略与导出。

约定:
- 通道顺序固定为 青 C / 品红 M / 黄 Y / 黑 K, plates 形状 (4, H, W), 取值 0~100 (百分比墨量)
- 总量 = C+M+Y+K, 单位也是百分比, 例如四路各 70 => 总量 280
- 简化混色规则(只用于屏幕预览, 不参与墨量判定):
      R = 255 * (1 - C/100) * (1 - K/100)
      G = 255 * (1 - M/100) * (1 - K/100)
      B = 255 * (1 - Y/100) * (1 - K/100)
"""

from __future__ import annotations

import csv
import os
from dataclasses import dataclass

import numpy as np
from PIL import Image

CHANNELS = ("C", "M", "Y", "K")
CHANNEL_NAMES = ("青 C", "品红 M", "黄 Y", "黑 K")

# 浮点比较容差: 总量恰好等于上限的像素不算超额
EPS = 1e-9

METHOD_NONE = "none"          # 不处理, 只看原图与超额
METHOD_PROPORTIONAL = "prop"  # 方式一: 四层等比缩减
METHOD_UCR = "ucr"            # 方式二: 先削彩色层保黑, 并给纯黑小字留边


# ---------------------------------------------------------------- 基础计算

def total_ink(plates: np.ndarray) -> np.ndarray:
    """每个像素的四通道总墨量, 形状 (H, W)。"""
    return plates.sum(axis=0)


def composite_rgb(plates: np.ndarray) -> np.ndarray:
    """按简化混色规则把 CMYK 合成为 RGB 预览图, 返回 uint8 (H, W, 3)。"""
    c, m, y, k = plates / 100.0
    r = 255.0 * (1.0 - c) * (1.0 - k)
    g = 255.0 * (1.0 - m) * (1.0 - k)
    b = 255.0 * (1.0 - y) * (1.0 - k)
    rgb = np.stack([r, g, b], axis=-1).clip(0.0, 255.0)
    return np.rint(rgb).astype(np.uint8)


def exceeding_mask(plates: np.ndarray, limit: float) -> np.ndarray:
    """严格大于上限才算超额; 恰好等于上限的像素返回 False。"""
    return total_ink(plates) > (limit + EPS)


def dilate(mask: np.ndarray, radius: int) -> np.ndarray:
    """二值图的四邻域膨胀, 用于给纯黑小字做留边。radius 为膨胀像素数。"""
    if radius <= 0:
        return mask.copy()
    out = mask.astype(bool).copy()
    for _ in range(int(radius)):
        grown = out.copy()
        grown[1:, :] |= out[:-1, :]
        grown[:-1, :] |= out[1:, :]
        grown[:, 1:] |= out[:, :-1]
        grown[:, :-1] |= out[:, 1:]
        out = grown
    return out


def rects_to_mask(rects, height: int, width: int) -> np.ndarray:
    """把矩形列表 (x0, y0, x1, y1) 转成布尔掩码。"""
    mask = np.zeros((height, width), dtype=bool)
    for x0, y0, x1, y1 in rects:
        x0, x1 = max(0, x0), min(width, x1)
        y0, y1 = max(0, y0), min(height, y1)
        mask[y0:y1, x0:x1] = True
    return mask


# ---------------------------------------------------------------- 报告结构

@dataclass
class Report:
    """一次预览的完整结果, 全部由原始通道重新计算得到。"""

    limit: float
    method: str
    drop_threshold: float
    plates_out: np.ndarray        # 处理后的四通道 (4, H, W)
    total_before: np.ndarray      # 处理前总量 (H, W)
    total_after: np.ndarray       # 处理后总量 (H, W)
    exceed_mask: np.ndarray       # 原图超额像素 (严格大于上限)
    contributions: np.ndarray     # (4, H, W), 超额像素由哪些通道造成
    changed_mask: np.ndarray      # 实际被改动的像素
    protected_mask: np.ndarray    # 本次受保护、禁止改动的像素
    unresolved_mask: np.ndarray   # 仍然超额、解决不了的像素
    drop: np.ndarray              # (4, H, W), 每通道被削掉的墨量
    drop_warn_mask: np.ndarray    # 满足上限但单通道掉墨超阈值的像素
    drop_warn_channels: np.ndarray  # (4, H, W), 具体是哪些通道掉太多

    @property
    def stats(self) -> dict:
        return {
            "exceed": int(self.exceed_mask.sum()),
            "changed": int(self.changed_mask.sum()),
            "unresolved": int(self.unresolved_mask.sum()),
            "drop_warn": int(self.drop_warn_mask.sum()),
            "protected": int(self.protected_mask.sum()),
        }


# ---------------------------------------------------------------- 两种降墨

def _reduce_proportional(plates: np.ndarray, limit: float,
                         work: np.ndarray, over: np.ndarray) -> None:
    """方式一: 超额像素的四个通道等比缩减, 使总量恰好等于上限。"""
    total = plates.sum(axis=0)
    factor = np.ones_like(total)
    factor[over] = limit / total[over]
    work[:] = plates * factor[None, :, :]


def _reduce_ucr(plates: np.ndarray, limit: float,
                work: np.ndarray, over: np.ndarray) -> None:
    """方式二: 先按比例削 C/M/Y 三个彩色层, 不够再动 K, 尽量保住明暗。

    彩色层内按各自占比分摊削减量 (保持彩墨之间的色相比例),
    彩色层削光仍不够的部分才从 K 削。
    """
    c, m, y, k = plates
    total = c + m + y + k
    chroma = c + m + y
    # 需要削掉的总量与彩色层能承担的量, 只在超额像素上计算
    need = np.zeros_like(total)
    need[over] = total[over] - limit
    cut_chroma = np.minimum(need, chroma)
    # 每个彩色层削掉 cut_chroma * (本层 / 彩色总量), 三层合计正好削掉 cut_chroma
    hit = over & (chroma > EPS)
    ratio = np.zeros_like(total)
    ratio[hit] = cut_chroma[hit] / chroma[hit]
    work[0] = c * (1.0 - ratio)
    work[1] = m * (1.0 - ratio)
    work[2] = y * (1.0 - ratio)
    work[3] = k - np.maximum(need - chroma, 0.0)
    work.clip(0.0, 100.0, out=work)


def analyze(original: np.ndarray, limit: float, method: str,
            protected_mask: np.ndarray, drop_threshold: float = 15.0) -> Report:
    """从原始通道出发做一次完整分析。

    每次调用都以 original 为基准, 不依赖上一次的结果, 因此反复改上限/策略时
    看到的都是对原图的处理, 不会出现逐级二次削减。
    """
    plates = np.asarray(original, dtype=np.float64)
    total_before = plates.sum(axis=0)
    exceed = total_before > (limit + EPS)
    contributions = (plates > 0.0) & exceed[None, :, :]

    protected = np.asarray(protected_mask, dtype=bool)
    work = plates.copy()
    over_changeable = exceed & ~protected

    if method == METHOD_PROPORTIONAL:
        _reduce_proportional(plates, limit, work, over_changeable)
    elif method == METHOD_UCR:
        _reduce_ucr(plates, limit, work, over_changeable)
    elif method == METHOD_NONE:
        pass
    else:
        raise ValueError(f"未知降墨方式: {method}")

    total_after = work.sum(axis=0)
    changed = np.any(np.abs(work - plates) > EPS, axis=0)
    unresolved = total_after > (limit + EPS)

    drop = plates - work
    # 掉墨警示只针对处理后已达标的像素: 达标但某一层削得太多, 明暗/色相会受影响
    now_within = ~unresolved
    drop_warn_channels = (drop > (drop_threshold + EPS)) & changed[None, :, :] & now_within
    drop_warn = np.any(drop_warn_channels, axis=0)

    return Report(
        limit=float(limit),
        method=method,
        drop_threshold=float(drop_threshold),
        plates_out=work,
        total_before=total_before,
        total_after=total_after,
        exceed_mask=exceed,
        contributions=contributions,
        changed_mask=changed,
        protected_mask=protected,
        unresolved_mask=unresolved,
        drop=drop,
        drop_warn_mask=drop_warn,
        drop_warn_channels=drop_warn_channels,
    )


# ---------------------------------------------------------------- 连通域列表

@dataclass
class Component:
    bbox: tuple           # (x0, y0, x1, y1), 开区间
    pixel_count: int
    max_total: float      # 区域内最高总墨量
    reason: str = ""      # 解决不了的原因


def label_components(mask: np.ndarray, total: np.ndarray,
                     reason_map: np.ndarray | None = None) -> list[Component]:
    """把掩码拆成连通域(四邻域), 返回按像素数降序的列表, 供"未解决列表"使用。"""
    height, width = mask.shape
    seen = np.zeros_like(mask, dtype=bool)
    comps: list[Component] = []
    for sy, sx in zip(*np.nonzero(mask)):
        sy, sx = int(sy), int(sx)
        if seen[sy, sx]:
            continue
        stack = [(sy, sx)]
        seen[sy, sx] = True
        minx = maxx = sx
        miny = maxy = sy
        count = 0
        max_total = -1.0
        reasons: dict[str, int] = {}
        while stack:
            y, x = stack.pop()
            count += 1
            minx, maxx = min(minx, x), max(maxx, x)
            miny, maxy = min(miny, y), max(maxy, y)
            max_total = max(max_total, float(total[y, x]))
            if reason_map is not None:
                r = reason_map[y, x]
                if r:
                    reasons[r] = reasons.get(r, 0) + 1
            for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
                if 0 <= ny < height and 0 <= nx < width and mask[ny, nx] and not seen[ny, nx]:
                    seen[ny, nx] = True
                    stack.append((ny, nx))
        reason = max(reasons, key=reasons.get) if reasons else ""
        comps.append(Component((minx, miny, maxx + 1, maxy + 1), count, max_total, reason))
    comps.sort(key=lambda c: c.pixel_count, reverse=True)
    return comps


# ---------------------------------------------------------------- 导出

def _plate_gray(channel: np.ndarray) -> Image.Image:
    """单通道转 8 位灰度: 0 墨量=白纸(255), 满墨=黑(0)。"""
    gray = 255.0 * (1.0 - np.clip(channel, 0.0, 100.0) / 100.0)
    return Image.fromarray(np.rint(gray).clip(0, 255).astype(np.uint8), mode="L")


def export_plates(plates: np.ndarray, out_dir: str, prefix: str = "plate") -> list[str]:
    """导出四张对应版图 (单通道 8 位灰度 PNG), 返回写入的文件路径。"""
    os.makedirs(out_dir, exist_ok=True)
    paths = []
    for i, ch in enumerate(CHANNELS):
        path = os.path.join(out_dir, f"{prefix}_{ch}.png")
        _plate_gray(plates[i]).save(path)
        paths.append(path)
    return paths


def export_anchor_csv(path: str, anchors: dict, original: np.ndarray,
                      processed: np.ndarray, limit: float) -> None:
    """导出固定锚点处理前后的通道值, 方便核对"读得到处理前后的通道值"。"""
    with open(path, "w", newline="", encoding="utf-8-sig") as f:
        writer = csv.writer(f)
        writer.writerow([
            "锚点", "x", "y",
            "原C", "原M", "原Y", "原K", "原总量",
            "后C", "后M", "后Y", "后K", "后总量", "判定",
        ])
        for name, (x, y) in anchors.items():
            o = original[:, y, x]
            p = processed[:, y, x]
            verdict = "超额" if o.sum() > limit + EPS else "达标"
            writer.writerow([
                name, x, y,
                *[f"{v:.2f}" for v in o], f"{o.sum():.2f}",
                *[f"{v:.2f}" for v in p], f"{p.sum():.2f}", verdict,
            ])
