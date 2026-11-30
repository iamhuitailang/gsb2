"""核对模块: 用干净真值评估遮罩效果, 并检查其它位置有没有被误改。"""

from __future__ import annotations

import numpy as np

from .geometry import rasterize_regions
from .stack import lightening_stack


def build_exclusion_masks(project, shape):
    """把工程里每帧的排除区(矩形/像素集合)转成布尔遮罩序列。"""
    n = len(project["frames"])
    masks = [None] * n
    for key, regions in project.get("exclusions", {}).items():
        masks[int(key)] = rasterize_regions(regions, shape)
    return masks


def verify_against_truth(frames, project, truth_stack, truth_source=None):
    """叠帧并与干净真值核对, 返回结构化报告。

    指标
    ----
    mask_pixels : 任一帧上被排除过的像素总数;
    inside_residual_max/mean : 排除区内结果与真值的最大/平均亮度差。
        亮线像素被排除后由其它帧的次佳值补位; 当亮线在某帧恰好盖住
        一个真实星点峰值时, 该帧的底层星点值已被覆盖、无法从单通道
        画面恢复, 这里会留下小残差(线星重合的物理上限), 不代表遮罩
        画错——是否"盖全"请看 outside_max_diff;
    inside_residual_pixels : 排除区内仍与真值不同的像素数;
    outside_max_diff : 排除区外与真值的最大亮度差。遮罩是逐帧隔离的,
        线外像素必须逐像素等于真值, 因此这里必须为 0; >0 说明有亮线
        像素没被任何遮罩盖住(遮罩画小了)或别处被误改;
    exact_match_pixels/all_pixels : 与真值完全相等的像素比例;
    missing_pixels : 所有帧都不可用的像素数;
    source_mismatch : 遮罩区外、非缺失像素中来源帧索引与真值不一致的
        数量(遮罩区内来源改变是排除的预期结果), 应为 0。
    """
    h, w = truth_stack.shape
    exclusions = build_exclusion_masks(project, (h, w))
    union_mask = np.zeros((h, w), dtype=bool)
    for m in exclusions:
        if m is not None:
            union_mask |= m

    stacked, source, missing = lightening_stack(
        frames, exclusions, fill_value=project.get("fill_value", 0)
    )
    diff = np.abs(stacked.astype(np.int16) - truth_stack.astype(np.int16))

    inside = union_mask
    outside = ~union_mask
    report = {
        "mask_pixels": int(union_mask.sum()),
        "inside_residual_max": int(diff[inside].max()) if inside.any() else 0,
        "inside_residual_mean": float(diff[inside].mean()) if inside.any() else 0.0,
        "inside_residual_pixels": int((diff[inside] > 0).sum()) if inside.any() else 0,
        "outside_max_diff": int(diff[outside].max()) if outside.any() else 0,
        "exact_match_pixels": int((diff == 0).sum()),
        "all_pixels": int(h * w),
        "exact_match_ratio": float((diff == 0).mean()),
        "missing_pixels": int(missing.sum()),
    }

    if truth_source is not None:
        sm = (source != truth_source) & ~missing & ~union_mask
        report["source_mismatch"] = int(sm.sum())
    else:
        report["source_mismatch"] = None

    report["stacked"] = stacked
    report["source"] = source
    report["missing"] = missing
    report["union_mask"] = union_mask
    report["diff"] = diff
    return report
