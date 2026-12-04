"""自带合成素材：

1. ``make_demo_scan`` —— 一张「彩扫线稿」合成图，故意包含题目里的全部麻烦：
   黑线 + 墨线旁的浅灰圈（双重边/晕边）、细淡铅笔线、带灰边的稿纸、
   小块不均匀底色、纸纹块，以及必须保留的红/蓝彩色批注。
   同时返回用于演示「手工参考 / 规则」的规范坐标与真值覆盖度。

2. ``make_fixed_samples`` —— 题目要求的三个固定小样：
   白衬、彩衬、半透明细线；每个小样都带合成时使用的真值 alpha，
   供像素级读出「原来的透明程度 vs 导出的透明程度」。

所有素材都是程序生成的 PNG 数组，不依赖网络或外部文件。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

from .core import CleanParams, Ref, Rule, make_ref

# ---------------------------------------------------------------------------
# 底层绘制：超采样栅格化覆盖度，保证软边 / 细线有已知 coverage
# ---------------------------------------------------------------------------

SS = 4  # 超采样倍数


def _line_cov(h: int, w: int, points: list[tuple[float, float]], width: float,
              alpha: float = 1.0, blur: float = 0.6, ss: int = SS) -> np.ndarray:
    """圆头折线的覆盖率掩码（0..1）。"""
    big = Image.new("L", (w * ss, h * ss), 0)
    d = ImageDraw.Draw(big)
    pts = [(float(x) * ss, float(y) * ss) for x, y in points]
    ww = max(1, int(round(width * ss)))
    fill = int(round(np.clip(alpha, 0.0, 1.0) * 255))
    if len(pts) == 1:
        x, y = pts[0]
        r = ww / 2.0
        d.ellipse([x - r, y - r, x + r, y + r], fill=fill)
    else:
        d.line(pts, fill=fill, width=ww, joint="curve")
        r = ww / 2.0
        for x, y in (pts[0], pts[-1]):
            d.ellipse([x - r, y - r, x + r, y + r], fill=fill)
    if blur > 0:
        big = big.filter(ImageFilter.GaussianBlur(max(0.1, blur * ss)))
    # 整数倍超采样用 BOX 面积降采样，得到的就是像素覆盖度
    small = big.resize((w, h), Image.Resampling.BOX)
    return np.asarray(small, dtype=np.float32) / 255.0


def _rect_outline_cov(h: int, w: int, rect: tuple[float, float, float, float],
                      width: float, alpha: float = 1.0, blur: float = 0.6,
                      ss: int = SS) -> np.ndarray:
    big = Image.new("L", (w * ss, h * ss), 0)
    d = ImageDraw.Draw(big)
    x0, y0, x1, y1 = [v * ss for v in rect]
    d.rectangle([x0, y0, x1, y1], outline=int(round(np.clip(alpha, 0, 1) * 255)),
                width=max(1, int(round(width * ss))))
    if blur > 0:
        big = big.filter(ImageFilter.GaussianBlur(max(0.1, blur * ss)))
    return np.asarray(big.resize((w, h), Image.Resampling.BOX), np.float32) / 255.0


def _ellipse_outline_cov(h: int, w: int, bbox: tuple[float, float, float, float],
                         width: float, alpha: float = 1.0, blur: float = 0.6,
                         ss: int = SS) -> np.ndarray:
    big = Image.new("L", (w * ss, h * ss), 0)
    d = ImageDraw.Draw(big)
    x0, y0, x1, y1 = [v * ss for v in bbox]
    d.ellipse([x0, y0, x1, y1], outline=int(round(np.clip(alpha, 0, 1) * 255)),
              width=max(1, int(round(width * ss))))
    if blur > 0:
        big = big.filter(ImageFilter.GaussianBlur(max(0.1, blur * ss)))
    return np.asarray(big.resize((w, h), Image.Resampling.BOX), np.float32) / 255.0


def _rect_fill_cov(h: int, w: int, rect: tuple[float, float, float, float],
                   alpha: float = 1.0, blur: float = 0.0, ss: int = SS) -> np.ndarray:
    big = Image.new("L", (w * ss, h * ss), 0)
    d = ImageDraw.Draw(big)
    x0, y0, x1, y1 = [v * ss for v in rect]
    d.rectangle([x0, y0, x1, y1], fill=int(round(np.clip(alpha, 0, 1) * 255)))
    if blur > 0:
        big = big.filter(ImageFilter.GaussianBlur(blur * ss))
    return np.asarray(big.resize((w, h), Image.Resampling.BOX), np.float32) / 255.0


def _composite(canvas: np.ndarray, color: tuple[int, int, int],
               cov: np.ndarray) -> np.ndarray:
    a = cov[..., None].astype(np.float32)
    col = np.asarray(color, dtype=np.float32)
    return canvas * (1.0 - a) + col * a


def _glow(cov: np.ndarray, radius: float, strength: float) -> np.ndarray:
    """把线稿覆盖度宽模糊后乘强度，得到对称的浅色晕环（扫描灰边 artifact）。"""
    img = Image.fromarray((np.clip(cov, 0.0, 1.0) * 255.0).astype(np.uint8), "L")
    img = img.filter(ImageFilter.GaussianBlur(radius))
    return np.clip(np.asarray(img, dtype=np.float32) / 255.0 * strength, 0.0, 1.0)


def _cubic(p0, c1, c2, p1, n: int = 24) -> list[tuple[float, float]]:
    pts = []
    for i in range(n):
        t = i / (n - 1)
        mt = 1.0 - t
        x = mt**3 * p0[0] + 3 * mt**2 * t * c1[0] + 3 * mt * t**2 * c2[0] + t**3 * p1[0]
        y = mt**3 * p0[1] + 3 * mt**2 * t * c1[1] + 3 * mt * t**2 * c2[1] + t**3 * p1[1]
        pts.append((x, y))
    return pts


# ---------------------------------------------------------------------------
# 主演示合成扫描件
# ---------------------------------------------------------------------------

DEMO_W, DEMO_H = 960, 660
PAGE = (44, 38, 916, 622)          # 稿纸在扫描床上的位置
INK_BLACK = (26, 26, 30)
INK_PENCIL = (92, 92, 100)
INK_HALO = (108, 108, 114)
INK_RED = (206, 38, 46)
INK_BLUE = (36, 86, 198)
PAPER_BASE = (245, 242, 234)
BED_COLOR = (228, 227, 222)


@dataclass
class DemoScan:
    rgb: np.ndarray                 # uint8 HxWx3，模拟的彩色扫描图
    meta: dict[str, Any]
    alpha_art_gt: np.ndarray       # 真正该保留的线稿覆盖度（不含灰圈/纸纹）


def _make_paper(pw: int, ph: int, rng: np.random.Generator,
                page_origin: tuple[int, int] = (0, 0),
                known_blocks_full: list[tuple[tuple[float, float, float, float], float]] | None = None
                ) -> np.ndarray:
    """暖白稿纸：低频不均 + 小块不均匀底色 + 纤维噪点 + 灰边。"""
    paper = np.empty((ph, pw, 3), np.float32)
    paper[:] = np.asarray(PAPER_BASE, np.float32)

    # 低频明暗起伏（光照/纸浆不均）
    grid = rng.normal(0, 1, (8, 12)).astype(np.float32)
    low_img = Image.fromarray(((grid * 10 + 128).clip(0, 255)).astype(np.uint8))
    low = (np.asarray(low_img.resize((pw, ph), Image.Resampling.BICUBIC), np.float32) - 128) / 128.0 * 9.0
    paper += low[..., None]

    # 随机小块不均匀底色（题目要求的「小块不均匀底色」）
    for _ in range(34):
        bw = int(rng.integers(7, 26))
        bh = int(rng.integers(6, 20))
        x0 = int(rng.integers(0, max(1, pw - bw)))
        y0 = int(rng.integers(0, max(1, ph - bh)))
        paper[y0:y0 + bh, x0:x0 + bw] += float(rng.uniform(-8.5, 8.5))

    # 几个已知位置、对比稍强的纸纹块（与脚本化擦除规则坐标一致，全图坐标）
    px0, py0 = page_origin
    for (bx0, by0, bx1, by1), delta in (known_blocks_full or []):
        rx0 = int(np.clip(bx0 - px0, 0, pw))
        rx1 = int(np.clip(bx1 - px0, 0, pw))
        ry0 = int(np.clip(by0 - py0, 0, ph))
        ry1 = int(np.clip(by1 - py0, 0, ph))
        if rx1 > rx0 and ry1 > ry0:
            paper[ry0:ry1, rx0:rx1] += delta

    # 细纤维 / 颗粒
    paper += rng.normal(0, 1.1, paper.shape).astype(np.float32)

    # 带灰边的稿纸：靠近纸边一圈变灰变暗
    ys = np.arange(ph)[:, None]
    xs = np.arange(pw)[None, :]
    dist = np.minimum(np.minimum(xs, pw - 1 - xs), np.minimum(ys, ph - 1 - ys))
    edge_near = np.exp(-dist / 7.0)[..., None]
    edge_wide = np.exp(-dist / 24.0)[..., None]
    gray_near = np.asarray((176, 174, 168), np.float32)
    gray_wide = np.asarray((196, 194, 188), np.float32)
    paper = paper * (1 - 0.55 * edge_near) + gray_near * (0.55 * edge_near)
    paper = paper * (1 - 0.16 * edge_wide) + gray_wide * (0.16 * edge_wide)
    return np.clip(paper, 0, 255)


def make_demo_scan(seed: int = 20261205) -> DemoScan:
    rng = np.random.default_rng(seed)
    w, h = DEMO_W, DEMO_H

    # 扫描床底色
    scan = np.empty((h, w, 3), np.float32)
    scan[:] = np.asarray(BED_COLOR, np.float32)
    scan += rng.normal(0, 0.8, scan.shape).astype(np.float32)

    # 稿纸投影（纸外一圈软阴影）
    px0, py0, px1, py1 = PAGE
    shadow = _rect_fill_cov(h, w, (px0 - 8, py0 - 6, px1 + 8, py1 + 10),
                            alpha=0.28, blur=13.0)
    scan = _composite(scan, (58, 58, 62), shadow)

    # 贴入稿纸
    pw, ph = px1 - px0, py1 - py0
    # 对比稍强的固定纸纹块（全图坐标），前两块正好落在 E1/E2 擦除区内
    known_blocks = [
        ((70, 545, 205, 600), -8.0),
        ((770, 400, 880, 465), 6.5),
        ((600, 585, 720, 610), -7.0),
    ]
    paper = _make_paper(pw, ph, rng, page_origin=(px0, py0),
                        known_blocks_full=known_blocks)
    scan[py0:py1, px0:px1] = paper

    art_gt = np.zeros((h, w), np.float32)  # 真正线稿的覆盖度（真值）

    def add_layer(color, cov, is_art=True):
        nonlocal scan, art_gt
        scan = _composite(scan, color, cov)
        if is_art:
            art_gt = np.maximum(art_gt, cov)

    # ---- 几何坐标（全图坐标系） -------------------------------------------
    body_rect = (205, 300, 430, 502)
    roof_pts = [(175, 308), (318, 200), (462, 308), (175, 308)]
    door_rect = (292, 398, 356, 502)
    win_rect = (232, 332, 288, 388)

    ground_pts = [(x, 506 + 7.0 * np.sin(x / 42.0)) for x in range(110, 831, 16)]
    sun_center = (706, 148)
    sun_bbox = (sun_center[0] - 40, sun_center[1] - 40,
                sun_center[0] + 40, sun_center[1] + 40)
    sun_rays = []
    for i in range(8):
        ang = i * np.pi / 4
        sun_rays.append([
            (sun_center[0] + 52 * np.cos(ang), sun_center[1] + 52 * np.sin(ang)),
            (sun_center[0] + 70 * np.cos(ang), sun_center[1] + 70 * np.sin(ang)),
        ])

    faint_curve = _cubic((505, 210), (580, 150), (680, 250), (855, 285), n=26)
    hatch_lines = [((250 + i * 22, 292), (276 + i * 22, 250)) for i in range(7)]
    red_circle = (650, 92, 762, 204)
    red_check = [(470, 470), (492, 494), (536, 438)]
    blue_squiggle = [(x, 552 + 5.0 * np.sin(x / 30.0)) for x in range(560, 871, 14)]
    flower_stem = [(140, 505), (138, 430), (142, 372)]
    flower_center = (142, 352)
    petal_bboxes = []
    for i in range(6):
        ang = i * np.pi / 3
        cx = flower_center[0] + 15 * np.cos(ang)
        cy = flower_center[1] + 15 * np.sin(ang)
        petal_bboxes.append((cx - 11, cy - 11, cx + 11, cy + 11))

    # ---- 1) 墨线旁的浅灰圈（问题 artifact：主线覆盖度的宽模糊淡晕，对称） ---
    body_core = _rect_outline_cov(h, w, body_rect, width=5, alpha=1.0, blur=0.5)
    roof_core = _line_cov(h, w, roof_pts, width=5, alpha=1.0, blur=0.5)
    ground_core = _line_cov(h, w, ground_pts, width=4, alpha=1.0, blur=0.5)
    add_layer(INK_HALO, _glow(body_core, radius=3.4, strength=0.50), is_art=False)
    add_layer(INK_HALO, _glow(roof_core, radius=3.4, strength=0.46), is_art=False)
    add_layer(INK_HALO, _glow(ground_core, radius=2.9, strength=0.42), is_art=False)

    # ---- 2) 黑色主线（软边抗锯齿） ---------------------------------------
    add_layer(INK_BLACK, body_core)
    add_layer(INK_BLACK, roof_core)
    add_layer(INK_BLACK, _rect_outline_cov(h, w, door_rect, width=4, alpha=1.0, blur=0.5))
    add_layer(INK_BLACK, _rect_outline_cov(h, w, win_rect, width=3, alpha=1.0, blur=0.4))
    add_layer(INK_BLACK, _line_cov(h, w, [(260, 332), (260, 388)], width=2.5, blur=0.4))
    add_layer(INK_BLACK, _line_cov(h, w, [(232, 360), (288, 360)], width=2.5, blur=0.4))
    add_layer(INK_BLACK, ground_core)
    add_layer(INK_BLACK, _ellipse_outline_cov(h, w, sun_bbox, width=4, alpha=1.0, blur=0.5))
    for ray in sun_rays:
        add_layer(INK_BLACK, _line_cov(h, w, ray, width=3, blur=0.4))
    add_layer(INK_BLACK, _line_cov(h, w, flower_stem, width=3, blur=0.5))
    for bb in petal_bboxes:
        add_layer(INK_BLACK, _ellipse_outline_cov(h, w, bb, width=2.6, blur=0.4))
    add_layer(INK_BLACK, _ellipse_outline_cov(
        h, w, (flower_center[0] - 7, flower_center[1] - 7,
               flower_center[0] + 7, flower_center[1] + 7), width=2.4, blur=0.4))

    # ---- 3) 细淡铅笔线（低覆盖、细） -------------------------------------
    add_layer(INK_PENCIL, _line_cov(h, w, faint_curve, width=2.4, alpha=0.30, blur=0.7))
    for a, b in hatch_lines:
        add_layer(INK_PENCIL, _line_cov(h, w, [a, b], width=1.3, alpha=0.28, blur=0.6))

    # ---- 4) 有意义的彩色批注（必须保留） ---------------------------------
    add_layer(INK_RED, _ellipse_outline_cov(h, w, red_circle, width=4.5, alpha=0.95, blur=0.4))
    add_layer(INK_RED, _line_cov(h, w, red_check, width=5, alpha=0.95, blur=0.4))
    add_layer(INK_BLUE, _line_cov(h, w, blue_squiggle, width=3.5, alpha=0.92, blur=0.4))

    # 扫描噪点
    scan += rng.normal(0, 1.15, scan.shape).astype(np.float32)
    rgb = np.clip(np.round(scan), 0, 255).astype(np.uint8)

    ground_ref_point = min(ground_pts, key=lambda p: abs(p[0] - 320))

    meta: dict[str, Any] = {
        "image_size": [w, h],
        "page_rect": list(PAGE),
        # 手工参考的规范落点（GUI 启动时自动放好，用户可关掉/删除/另加）
        "paper_refs": [
            {"x": 105, "y": 180, "name": "纸白P1·左上净纸"},
            {"x": 560, "y": 110, "name": "纸白P2·太阳左侧"},
            {"x": 860, "y": 360, "name": "纸白P3·右侧净纸"},
            {"x": 300, "y": 560, "name": "纸白P4·下方净纸"},
        ],
        "ink_refs": [
            {"x": 205, "y": 420, "name": "纯墨I1·屋墙"},
            {"x": 318, "y": 200, "name": "纯墨I2·屋顶尖"},
            {"x": int(round(ground_ref_point[0])), "y": int(round(ground_ref_point[1])),
             "name": "纯墨I3·地平线"},
            {"x": 706, "y": 108, "name": "纯墨I4·太阳顶"},
        ],
        # 脚本化选区：保留淡线一段；擦除纸纹块 / 灰边；最后一个擦除区与保留段交叠
        "keep_rules": [
            {
                "name": "保留K1·淡铅笔曲线",
                "shape": {"type": "stroke", "points": faint_curve, "width": 7.0},
            },
        ],
        "erase_rules": [
            {"name": "擦除E1·纸纹块左下", "shape": {"type": "rect", "rect": [70, 545, 205, 600]}},
            {"name": "擦除E2·纸纹块右中", "shape": {"type": "rect", "rect": [770, 400, 880, 465]}},
            {"name": "擦除E3·稿纸灰边左上角", "shape": {"type": "rect", "rect": [44, 38, 128, 122]}},
            {"name": "擦除E4·纹理区(与淡线交叠)", "shape": {"type": "rect", "rect": [500, 170, 596, 240]}},
            {"name": "擦除E5·稿纸灰边上边", "shape": {"type": "rect", "rect": [28, 22, 932, 64]}},
            {"name": "擦除E6·稿纸灰边下边", "shape": {"type": "rect", "rect": [28, 598, 932, 638]}},
            {"name": "擦除E7·稿纸灰边左边", "shape": {"type": "rect", "rect": [28, 22, 76, 638]}},
            {"name": "擦除E8·稿纸灰边右边", "shape": {"type": "rect", "rect": [884, 22, 932, 638]}},
        ],
        "overlap_policy": "keep_wins",
        "texture_blocks": known_blocks,
        "color_marks": {"red_circle": red_circle, "red_check": red_check,
                        "blue_squiggle": [list(p) for p in blue_squiggle]},
    }
    return DemoScan(rgb=rgb, meta=meta, alpha_art_gt=art_gt)


@dataclass
class Workspace:
    """GUI 与无头流程共用的一份完整工作状态。"""

    name: str
    rgb: np.ndarray
    refs: list[Ref]
    rules: list[Rule]
    params: CleanParams
    policy: str
    meta: dict[str, Any] = field(default_factory=dict)
    alpha_gt: np.ndarray | None = None
    source_path: str | None = None


def build_demo_workspace() -> Workspace:
    """生成自带合成图，并把题目要求的参考 / 选区 / 策略全部预置好。"""
    demo = make_demo_scan()
    meta = demo.meta
    refs: list[Ref] = []
    for i, spec in enumerate(meta["paper_refs"], 1):
        refs.append(make_ref(f"P{i}", "paper", spec["x"], spec["y"], demo.rgb,
                             name=spec["name"]))
    for i, spec in enumerate(meta["ink_refs"], 1):
        refs.append(make_ref(f"I{i}", "ink", spec["x"], spec["y"], demo.rgb,
                             name=spec["name"]))

    rules: list[Rule] = []
    order = 0
    for i, spec in enumerate(meta["keep_rules"], 1):
        rules.append(Rule(id=f"K{i}", kind="keep", shape=spec["shape"],
                          name=spec["name"], order=order))
        order += 1
    for i, spec in enumerate(meta["erase_rules"], 1):
        rules.append(Rule(id=f"E{i}", kind="erase", shape=spec["shape"],
                          name=spec["name"], order=order))
        order += 1

    params = CleanParams(gamma=1.0, knee=0.05, knee_width=0.10,
                         color_protect=True, chroma_threshold=26.0,
                         keep_strength=0.55)
    return Workspace(name="自带合成扫描图", rgb=demo.rgb, refs=refs, rules=rules,
                     params=params, policy=meta["overlap_policy"], meta=meta,
                     alpha_gt=demo.alpha_art_gt)


# ---------------------------------------------------------------------------
# 固定校准小样：白衬 / 彩衬 / 半透明细线
# ---------------------------------------------------------------------------

SAMPLE_SIZE = 160


@dataclass
class FixedSample:
    key: str
    title: str
    rgb: np.ndarray               # 模拟扫描图 uint8（无 alpha）
    alpha_gt: np.ndarray          # 合成时使用的覆盖度真值 float32
    refs_spec: list[tuple[str, int, int]]   # (kind, x, y)
    paper_color: tuple[int, int, int]
    ink_color: tuple[int, int, int]
    probes: list[dict[str, Any]]  # 像素级校验点


def _sample_line(rgb: np.ndarray, color, points, width, alpha, blur=0.5):
    h, w = rgb.shape[:2]
    cov = _line_cov(h, w, points, width, alpha=alpha, blur=blur)
    out = _composite(rgb.astype(np.float32), color, cov)
    return np.clip(np.round(out), 0, 255).astype(np.uint8), cov


def make_fixed_samples() -> list[FixedSample]:
    s = SAMPLE_SIZE
    samples: list[FixedSample] = []

    # 1) 白衬：纯白底板 + 一根软边黑线
    white = np.full((s, s, 3), 255, np.uint8)
    rgb_a, gt_a = _sample_line(white, (18, 18, 22), [(80, 18), (80, 142)],
                               width=3.0, alpha=1.0, blur=0.7)
    samples.append(FixedSample(
        key="white_back", title="白衬·软边黑线", rgb=rgb_a, alpha_gt=gt_a,
        refs_spec=[("paper", 12, 12), ("ink", 80, 40)],
        paper_color=(255, 255, 255), ink_color=(18, 18, 22),
        probes=[{"name": "线芯", "x": 80, "y": 80, "gt_alpha": float(gt_a[80, 80])},
                {"name": "纸底", "x": 20, "y": 20, "gt_alpha": 0.0}]))

    # 2) 彩衬：纯色蓝底板 + 同一根软边黑线（纸白参考=彩色底板）
    color_back = np.full((s, s, 3), (62, 126, 176), np.uint8)
    rgb_b, gt_b = _sample_line(color_back, (15, 15, 18), [(80, 18), (80, 142)],
                               width=3.0, alpha=1.0, blur=0.7)
    samples.append(FixedSample(
        key="color_back", title="彩衬·蓝底黑线", rgb=rgb_b, alpha_gt=gt_b,
        refs_spec=[("paper", 12, 12), ("ink", 80, 40)],
        paper_color=(62, 126, 176), ink_color=(15, 15, 18),
        probes=[{"name": "线芯", "x": 80, "y": 80, "gt_alpha": float(gt_b[80, 80])},
                {"name": "彩底", "x": 20, "y": 20, "gt_alpha": 0.0}]))

    # 3) 半透明细线：三条已知覆盖度的 1~2px 黑线 + 一条灰铅笔线
    paper_c = np.full((s, s, 3), (250, 248, 242), np.uint8)
    rgb_c = paper_c.copy()
    gt_c = np.zeros((s, s), np.float32)
    probes = []
    line_specs = [(40, 0.20, 1.6, (12, 12, 16)),
                  (80, 0.40, 1.8, (12, 12, 16)),
                  (120, 0.60, 2.0, (12, 12, 16))]
    for y, a, width, col in line_specs:
        rgb_c, cov = _sample_line(rgb_c, col, [(18, y), (142, y)],
                                  width=width, alpha=a, blur=0.45)
        gt_c = np.maximum(gt_c, cov)
        probes.append({"name": f"细线α={a:.2f}", "x": 80, "y": y,
                        "gt_alpha": float(cov[y, 80])})
    # 一条灰色铅笔半透明线（材料色本身偏灰）
    rgb_c, cov_p = _sample_line(rgb_c, (90, 90, 98), [(18, 60), (142, 60)],
                                width=1.4, alpha=0.35, blur=0.5)
    gt_c = np.maximum(gt_c, cov_p)
    probes.append({"name": "灰铅笔线", "x": 80, "y": 60,
                   "gt_alpha": float(cov_p[60, 80])})
    # 右上角一枚实心纯墨刻度，作为该小样的「纯墨参考」落点
    tick_cov = _rect_fill_cov(s, s, (146, 10, 157, 21), alpha=1.0, blur=0.3)
    rgb_c = np.clip(np.round(_composite(rgb_c.astype(np.float32), (12, 12, 16), tick_cov)),
                    0, 255).astype(np.uint8)
    gt_c = np.maximum(gt_c, tick_cov)
    samples.append(FixedSample(
        key="thin_line", title="半透明细线·三档覆盖", rgb=rgb_c, alpha_gt=gt_c,
        refs_spec=[("paper", 12, 12), ("ink", 151, 15)],
        paper_color=(250, 248, 242), ink_color=(12, 12, 16),
        probes=probes))

    return samples


def sample_refs(sample: FixedSample) -> list[Ref]:
    return [make_ref(f"R{i+1}", kind, x, y, sample.rgb,
                     name=("底色参考" if kind == "paper" else "纯墨参考"))
            for i, (kind, x, y) in enumerate(sample.refs_spec)]


def save_png(arr: np.ndarray, path: str | Path) -> Path:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(arr, mode="RGBA" if arr.ndim == 3 and arr.shape[2] == 4 else None).save(path)
    return path
