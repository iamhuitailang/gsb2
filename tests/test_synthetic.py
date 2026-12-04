"""合成素材的结构与题目要素覆盖测试。"""

import numpy as np

from lineclean.synthetic import (DEMO_H, DEMO_W, make_demo_scan,
                                  make_fixed_samples, build_demo_workspace)


def test_demo_scan_shapes_and_required_ingredients():
    demo = make_demo_scan()
    rgb = demo.rgb
    assert rgb.shape == (DEMO_H, DEMO_W, 3)
    assert rgb.dtype == np.uint8
    assert demo.alpha_art_gt.shape == (DEMO_H, DEMO_W)
    assert 0.0 <= demo.alpha_art_gt.min() and demo.alpha_art_gt.max() <= 1.0

    # 黑色主线：存在足够多接近纯墨的像素
    lum = rgb.astype(np.float32) @ np.array([0.299, 0.587, 0.114])
    assert (lum < 60).sum() > 300

    # 浅灰圈 / 淡线：存在介于纸与墨之间的中性灰像素
    mid = (lum > 120) & (lum < 225)
    assert mid.sum() > 500

    # 彩色批注：红、蓝像素都真实存在
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    red = (r > 150) & (g < 120) & (b < 120)
    blue = (b > 140) & (r < 100) & (g < 140)
    assert red.sum() > 40
    assert blue.sum() > 40

    # 元数据里的参考落点都在图内
    for key in ("paper_refs", "ink_refs"):
        for spec in demo.meta[key]:
            assert 0 <= spec["x"] < DEMO_W
            assert 0 <= spec["y"] < DEMO_H
    assert len(demo.meta["paper_refs"]) >= 3
    assert len(demo.meta["ink_refs"]) >= 3
    assert len(demo.meta["keep_rules"]) >= 1
    assert len(demo.meta["erase_rules"]) >= 2


def test_demo_workspace_wires_refs_and_rules():
    ws = build_demo_workspace()
    assert ws.rgb.shape == (DEMO_H, DEMO_W, 3)
    assert sum(1 for r in ws.refs if r.kind == "paper") >= 3
    assert sum(1 for r in ws.refs if r.kind == "ink") >= 3
    assert any(r.kind == "keep" for r in ws.rules)
    assert any(r.kind == "erase" for r in ws.rules)
    # 预置的 E4 擦除矩形与 K1 保留段在画面上确实交叠
    from lineclean.core import rasterize_shape
    h, w = ws.rgb.shape[:2]
    k_masks = [rasterize_shape(r.shape, h, w) for r in ws.rules if r.kind == "keep"]
    e_masks = [rasterize_shape(r.shape, h, w) for r in ws.rules if r.kind == "erase"]
    k = np.maximum.reduce(k_masks)
    e = np.maximum.reduce(e_masks)
    assert ((k > 0.5) & (e > 0.5)).sum() > 50


def test_fixed_samples_have_known_alphas():
    samples = make_fixed_samples()
    keys = [s.key for s in samples]
    assert keys == ["white_back", "color_back", "thin_line"]
    for s in samples:
        assert s.rgb.shape == (160, 160, 3)
        assert s.alpha_gt.shape == (160, 160)
        assert s.alpha_gt.max() > 0.9  # 白衬/彩衬线芯、细线小样的纯墨刻度
    thin = next(s for s in samples if s.key == "thin_line")
    alpha_levels = [p["gt_alpha"] for p in thin.probes if p["name"].startswith("细线")]
    assert len(alpha_levels) == 3
    assert alpha_levels[0] < alpha_levels[1] < alpha_levels[2]
