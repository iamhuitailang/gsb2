"""核心算法测试：参考软估计、彩色保护、规则交叠策略、可疑检测。"""

import numpy as np
import pytest

from lineclean.core import (CleanParams, Rule, apply_rules, detect_issues,
                            estimate_matte, make_ref, rasterize_shape)
from lineclean.synthetic import build_demo_workspace, make_fixed_samples, sample_refs


IDENTITY = CleanParams(gamma=1.0, knee=0.0, knee_width=0.09)


def test_white_back_sample_alpha_matches_known_coverage():
    sample = next(s for s in make_fixed_samples() if s.key == "white_back")
    refs = sample_refs(sample)
    matte = estimate_matte(sample.rgb, refs, IDENTITY)
    # 线芯探针：真值是合成时用的 coverage，估计应很接近
    p = sample.probes[0]
    est = float(matte.alpha[p["y"], p["x"]])
    assert abs(est - p["gt_alpha"]) < 0.08, (est, p["gt_alpha"])
    # 纸底必须接近 0（软边但不残留灰）
    assert matte.alpha[20, 20] < 0.03
    # 中性线的导出颜色锚定到启用的纯墨参考（邻域最暗簇测到的芯色），且确实是深色
    assert tuple(matte.out_rgb[80, 80]) == matte.k_color
    assert all(v < 80 for v in matte.out_rgb[80, 80])
    assert tuple(refs[1].color) == matte.k_color


def test_color_back_sample_uses_colored_paper_reference():
    sample = next(s for s in make_fixed_samples() if s.key == "color_back")
    matte = estimate_matte(sample.rgb, sample_refs(sample), IDENTITY)
    p = sample.probes[0]
    est = float(matte.alpha[p["y"], p["x"]])
    assert abs(est - p["gt_alpha"]) < 0.10
    # 彩色底板本身不应被判成墨迹
    assert matte.alpha[20, 20] < 0.05
    # 纸色中位应锚定到蓝色底板，而不是兜底的白色
    assert matte.p_color[2] > matte.p_color[0] + 40


def test_thin_line_three_alpha_levels_recovered_in_order():
    sample = next(s for s in make_fixed_samples() if s.key == "thin_line")
    matte = estimate_matte(sample.rgb, sample_refs(sample), IDENTITY)
    vals = []
    for p in sample.probes:
        if p["name"].startswith("细线"):
            vals.append((p["name"], p["gt_alpha"], float(matte.alpha[p["y"], p["x"]])))
    for name, gt, est in vals:
        assert abs(est - gt) < 0.10, (name, gt, est)
    assert vals[0][2] < vals[1][2] < vals[2][2]


def test_color_annotations_are_protected():
    ws = build_demo_workspace()
    matte = estimate_matte(ws.rgb, ws.refs, ws.params)
    rgb = ws.rgb
    r, g, b = rgb[..., 0].astype(int), rgb[..., 1].astype(int), rgb[..., 2].astype(int)

    red_mask = (r > 150) & (g < 120) & (b < 120)
    assert red_mask.sum() > 40
    assert matte.alpha[red_mask].mean() > 0.8
    out = matte.out_rgb
    assert out[red_mask, 0].mean() > out[red_mask, 1].mean() + 60
    assert out[red_mask, 0].mean() > out[red_mask, 2].mean() + 60

    blue_mask = (b > 140) & (r < 100) & (g < 140)
    assert blue_mask.sum() > 40
    assert matte.alpha[blue_mask].mean() > 0.8
    assert out[blue_mask, 2].mean() > out[blue_mask, 0].mean() + 60


def test_toggling_refs_changes_and_fallback_works():
    ws = build_demo_workspace()
    full = estimate_matte(ws.rgb, ws.refs, ws.params).alpha
    # 关掉全部纯墨参考：走最暗 5% 兜底，仍应给出合理的线稿 alpha
    refs_no_ink = [r for r in ws.refs if r.kind != "ink"]
    no_ink = estimate_matte(ws.rgb, refs_no_ink, ws.params).alpha
    assert no_ink.shape == full.shape
    assert no_ink[full > 0.9].mean() > 0.5  # 主线仍被保留
    # 关掉某个参考后结果可复算（留一敏感性函数不报错且范围合法）
    from lineclean.core import leave_one_out_sensitivity
    sens = leave_one_out_sensitivity(ws.rgb, ws.refs, ws.params)
    assert sens.shape == full.shape
    assert 0.0 <= sens.min() and sens.max() <= 1.0


def _overlap_rules():
    h = w = 48
    keep = Rule(id="K1", kind="keep", order=0, name="淡线",
                shape={"type": "stroke", "points": [(4, 24), (44, 24)], "width": 12.0})
    erase = Rule(id="E1", kind="erase", order=1, name="纹理区",
                 shape={"type": "rect", "rect": [20, 6, 46, 42]})
    return h, w, [keep, erase]


def test_overlap_policies():
    h, w, rules = _overlap_rules()
    base = np.full((h, w), 0.30, np.float32)

    mk = rasterize_shape(rules[0].shape, h, w)
    me = rasterize_shape(rules[1].shape, h, w)
    overlap = (mk > 0.5) & (me > 0.5)
    assert overlap.sum() > 20

    keep_wins = apply_rules(base, rules, h, w, policy="keep_wins", keep_strength=0.8)
    assert keep_wins.alpha[overlap].mean() > 0.7
    # 擦除区里远离保留线段的部分应被真正擦成 0
    assert keep_wins.alpha[10, 30] < 0.05

    erase_wins = apply_rules(base, rules, h, w, policy="erase_wins", keep_strength=0.8)
    assert erase_wins.alpha[overlap].mean() < 0.05

    # last_wins：erase order 更晚 → 交叠处被擦
    last = apply_rules(base, rules, h, w, policy="last_wins", keep_strength=0.8)
    assert last.alpha[overlap].mean() < 0.05
    # 调换顺序后后画的保留生效
    rules_rev = [Rule(id="E1", kind="erase", order=0,
                       shape=rules[1].shape),
                 Rule(id="K1", kind="keep", order=1,
                      shape=rules[0].shape)]
    last2 = apply_rules(base, rules_rev, h, w, policy="last_wins", keep_strength=0.8)
    assert last2.alpha[overlap].mean() > 0.7


def test_keep_rule_lifts_faint_segment_and_erase_zeroes():
    h = w = 60
    rgb = np.full((h, w, 3), 245, np.uint8)
    refs = [make_ref("P1", "paper", 5, 5, rgb),
            make_ref("I1", "ink", 30, 30,
                     np.full((h, w, 3), 20, np.uint8))]
    # 上面的 ink 参考色取的是整幅暗图，仅用于构造；直接测规则层
    alpha = np.full((h, w), 0.25, np.float32)
    keep = Rule(id="K", kind="keep", order=0,
                shape={"type": "stroke", "points": [(10, 30), (50, 30)], "width": 10})
    out = apply_rules(alpha, [keep], h, w, policy="keep_wins", keep_strength=0.9)
    assert out.alpha[30, 30] > 0.85
    erase = Rule(id="E", kind="erase", order=1,
                 shape={"type": "rect", "rect": [0, 0, 20, 60]})
    out2 = apply_rules(alpha, [keep, erase], h, w, policy="erase_wins",
                       keep_strength=0.9)
    assert out2.alpha[30, 5] < 0.05


def test_detect_double_edge_flags_ring_around_core():
    h = w = 80
    rgb = np.full((h, w, 3), 250, np.uint8)
    alpha = np.zeros((h, w), np.float32)
    # 黑色墨核
    rgb[28:52, 28:52] = 20
    alpha[28:52, 28:52] = 1.0
    # 紧贴核外的浅灰圈（中性、低 alpha）
    ring = np.zeros((h, w), bool)
    ring[24:28, 26:54] = True
    ring[52:56, 26:54] = True
    ring[26:54, 24:28] = True
    ring[26:54, 52:56] = True
    rgb[ring] = 214
    alpha[ring] = 0.22
    issues = detect_issues(rgb, alpha, matte=None, refs=None,
                           params=CleanParams())
    assert issues.double_edge.sum() > 0
    # 纯纸区域不应被标
    assert not issues.double_edge[5, 5]


def test_detect_doubtful_on_reference_sensitivity():
    ws = build_demo_workspace()
    matte = estimate_matte(ws.rgb, ws.refs, ws.params)
    issues = detect_issues(ws.rgb, matte.alpha, matte, ws.refs, ws.params)
    # 整套真实素材跑下来，两类标记都应能给出少量像素（至少不报错且掩码合法）
    assert issues.double_edge.shape == ws.rgb.shape[:2]
    assert issues.doubtful.shape == ws.rgb.shape[:2]
    assert issues.double_edge.dtype == bool and issues.doubtful.dtype == bool
