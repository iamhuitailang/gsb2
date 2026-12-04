"""核心算法：用手工参考（纸白 / 纯墨）做软边 matte，叠加保留 / 擦除规则，
并标出疑似双重扣边与存疑像素。

设计要点
--------
扫描线稿可以近似为混合模型::

    扫描色 c = alpha * 墨色 K + (1 - alpha) * 纸色 P

* 几块启用的「纸白」参考给出纸色簇，几块「纯墨」参考给出墨色簇；
  把每个像素投影到 P→K 轴上，用参考簇自身的散布标定 0/1 端点，
  得到连续的 alpha —— 软边（抗锯齿、淡铅笔）自然保留，而不是二值化。
* 高饱和的彩色标注（红/蓝笔）不走中性墨轴，单独做彩色保护，
  并反解出它自己的墨色，避免去灰底时被一起吃掉。
* 用户画的「保留淡线」「擦除纸纹」是硬规则层；两个选区交叠时按
  keep_wins / erase_wins / last_wins 三种当前策略仲裁。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Sequence

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

RGB = tuple[int, int, int]

LUMA = np.array([0.299, 0.587, 0.114], dtype=np.float32)


# ---------------------------------------------------------------------------
# 数据模型
# ---------------------------------------------------------------------------

@dataclass
class Ref:
    """一个手工参考点。color 是点击位置小邻域的中位色，比单点更稳。"""

    id: str
    kind: str          # 'paper'（纸白/底色）或 'ink'（纯墨）
    x: int
    y: int
    color: RGB
    enabled: bool = True
    name: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "kind": self.kind,
            "x": int(self.x),
            "y": int(self.y),
            "color": [int(v) for v in self.color],
            "enabled": bool(self.enabled),
            "name": self.name,
        }


@dataclass
class Rule:
    """一条选区规则。shape 见 rasterize_shape 支持的类型。"""

    id: str
    kind: str          # 'keep'（保留淡线）或 'erase'（擦除纸纹/灰边）
    shape: dict[str, Any]
    enabled: bool = True
    name: str = ""
    order: int = 0

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "kind": self.kind,
            "shape": self.shape,
            "enabled": bool(self.enabled),
            "name": self.name,
            "order": int(self.order),
        }


@dataclass
class CleanParams:
    """估计与规则的可调参数（GUI 滑块 / CLI / 测试共用）。"""

    gamma: float = 1.0            # alpha 软曲线指数：>1 更干脆，<1 更留淡
    knee: float = 0.03            # 浅底抑制起点（把近纸噪点压向 0）
    knee_width: float = 0.09     # 浅底抑制过渡宽度
    color_protect: bool = True   # 保护高饱和彩色标注
    chroma_threshold: float = 26.0
    keep_strength: float = 0.75  # 保留画笔在选区中心把 alpha 托到的下限
    marker_sensitivity: float = 0.12  # 留一参考敏感性 → 存疑标记阈值
    fringe_alpha_max: float = 0.50  # 双重扣边候选的 alpha 上限


@dataclass
class Matte:
    alpha: np.ndarray          # HxW float32，参考估计出的覆盖度 0..1（未加规则）
    out_rgb: np.ndarray       # HxWx3 uint8，建议写入透明 PNG 的前景色
    t: np.ndarray              # HxW 投影坐标（0≈纸，1≈墨）
    p_color: RGB               # 实际使用的纸色（中位）
    k_color: RGB               # 实际使用的墨色（中位）
    color_mask: np.ndarray     # HxW bool，彩色保护像素
    confidence: np.ndarray     # HxW float32，越接近 0/1 越确定


@dataclass
class FinalMatte:
    alpha: np.ndarray          # HxW float32，叠加规则后的最终 alpha
    keep_mask: np.ndarray      # HxW float32，保留选区覆盖
    erase_mask: np.ndarray     # HxW float32，擦除选区覆盖
    overlap_mask: np.ndarray   # HxW bool，两个选区实质交叠
    policy: str


@dataclass
class Issues:
    double_edge: np.ndarray    # HxW bool，疑似双重扣边 / 残留浅灰圈
    doubtful: np.ndarray       # HxW bool，存疑像素
    sensitivity: np.ndarray    # HxW float32，关掉任一参考后的最大 alpha 变动
    axis_residual: np.ndarray  # HxW float32，到 P→K 混合轴的距离


# ---------------------------------------------------------------------------
# 参考点工具
# ---------------------------------------------------------------------------

def patch_color(rgb: np.ndarray, x: int, y: int, radius: int = 2) -> RGB:
    """取 (x,y) 周围 (2r+1) 邻域的中位色，避免恰好点在噪点上。"""
    h, w = rgb.shape[:2]
    x0, x1 = max(0, x - radius), min(w, x + radius + 1)
    y0, y1 = max(0, y - radius), min(h, y + radius + 1)
    patch = rgb[y0:y1, x0:x1].reshape(-1, 3)
    med = np.median(patch, axis=0)
    return tuple(int(round(v)) for v in med)  # type: ignore[return-value]


def reference_color(rgb: np.ndarray, x: int, y: int, kind: str,
                   radius: int = 2) -> RGB:
    """参考点取色。

    纸白/底色参考取邻域中位色（代表这片纸，抗噪）；
    纯墨参考取邻域内最暗的 1/4 像素的中位色——细墨线在扫描图里芯部可能
    只有 1~2px，5×5 邻域的整体中位会落到抗锯齿边上，取最暗一簇相当于
    把点击位置吸附到最近的墨芯。
    """
    h, w = rgb.shape[:2]
    x0, x1 = max(0, x - radius), min(w, x + radius + 1)
    y0, y1 = max(0, y - radius), min(h, y + radius + 1)
    patch = rgb[y0:y1, x0:x1].reshape(-1, 3).astype(np.float32)
    if kind == "ink" and len(patch) >= 4:
        lum = patch @ LUMA
        k = max(1, len(patch) // 4)
        darkest = patch[np.argsort(lum)[:k]]
        color = np.median(darkest, axis=0)
    else:
        color = np.median(patch, axis=0)
    return tuple(int(round(v)) for v in color)  # type: ignore[return-value]


def make_ref(ref_id: str, kind: str, x: int, y: int, rgb: np.ndarray,
             name: str = "", enabled: bool = True) -> Ref:
    x = int(np.clip(x, 0, rgb.shape[1] - 1))
    y = int(np.clip(y, 0, rgb.shape[0] - 1))
    return Ref(id=ref_id, kind=kind, x=x, y=y,
               color=reference_color(rgb, x, y, kind), enabled=enabled, name=name)


def suggest_references(rgb: np.ndarray, n_paper: int = 4,
                       n_ink: int = 4, window: int = 46,
                       seed: int = 0) -> list[tuple[str, int, int]]:
    """为普通导入图片自动挑一组参考坐标。

    纸白：在均匀网格的每个格子里找最亮像素（覆盖不同深浅的纸/底）；
    纯墨：同样分格子找最暗像素（尽量落在不同笔画上）。
    返回 [(kind, x, y), ...]，kind 为 'paper' / 'ink'。
    """
    h, w = rgb.shape[:2]
    lum = (rgb.astype(np.float32) @ LUMA)
    rng = np.random.default_rng(seed)
    out: list[tuple[str, int, int]] = []

    def pick(grid_n: int, want: str) -> list[tuple[str, int, int]]:
        coords: list[tuple[str, int, int]] = []
        cols = max(2, int(round(np.sqrt(grid_n * w / max(h, 1)))))
        rows = max(1, int(np.ceil(grid_n / cols)))
        cells = [(cx, cy) for cy in range(rows) for cx in range(cols)]
        rng.shuffle(cells)
        for cx, cy in cells:
            if len(coords) >= grid_n:
                break
            gx0 = int(cx * w / cols)
            gx1 = int((cx + 1) * w / cols)
            gy0 = int(cy * h / rows)
            gy1 = int((cy + 1) * h / rows)
            gx = (gx0 + gx1) // 2
            gy = (gy0 + gy1) // 2
            x0, x1 = max(0, gx - window), min(w, gx + window)
            y0, y1 = max(0, gy - window), min(h, gy + window)
            region = lum[y0:y1, x0:x1]
            if want == "paper":
                idx = np.unravel_index(np.argmax(region), region.shape)
            else:
                idx = np.unravel_index(np.argmin(region), region.shape)
            coords.append((want, x0 + int(idx[1]), y0 + int(idx[0])))
        return coords

    out.extend(pick(n_paper, "paper"))
    out.extend(pick(n_ink, "ink"))
    return out


def refs_from_suggestion(rgb: np.ndarray,
                          suggestions: Sequence[tuple[str, int, int]]) -> list[Ref]:
    """把 suggest_references 的坐标变成带中位色的 Ref 列表。"""
    refs: list[Ref] = []
    counters = {"paper": 0, "ink": 0}
    for kind, x, y in suggestions:
        counters[kind] += 1
        prefix = "P" if kind == "paper" else "I"
        refs.append(make_ref(f"{prefix}{counters[kind]}", kind, x, y, rgb,
                             name=f"{'纸白' if kind == 'paper' else '纯墨'}{counters[kind]}"))
    return refs


# ---------------------------------------------------------------------------
# 软 alpha 估计
# ---------------------------------------------------------------------------

def _cluster_colors(refs: Sequence[Ref], kind: str) -> np.ndarray | None:
    cols = [np.asarray(r.color, dtype=np.float32)
            for r in refs if r.enabled and r.kind == kind]
    if not cols:
        return None
    return np.stack(cols, axis=0)


def estimate_matte(rgb: np.ndarray, refs: Sequence[Ref],
                   params: CleanParams | None = None) -> Matte:
    """根据启用的参考估计每个像素的墨迹覆盖度与建议前景色。"""
    if params is None:
        params = CleanParams()
    rgb_f = rgb.astype(np.float32)
    h, w = rgb.shape[:2]
    lum = rgb_f @ LUMA

    paper_cols = _cluster_colors(refs, "paper")
    ink_cols = _cluster_colors(refs, "ink")

    # 参考缺失时的兜底：最亮 5% 当中位纸色，最暗 5% 当中位墨色
    if paper_cols is not None and len(paper_cols):
        p = np.median(paper_cols, axis=0)
        p_ref_t = paper_cols
    else:
        bright = rgb_f[lum >= np.percentile(lum, 95)]
        p = np.median(bright, axis=0) if len(bright) else np.array([255, 255, 255], np.float32)
        p_ref_t = p[None, :]
    if ink_cols is not None and len(ink_cols):
        k = np.median(ink_cols, axis=0)
        k_ref_t = ink_cols
    else:
        dark = rgb_f[lum <= np.percentile(lum, 5)]
        k = np.median(dark, axis=0) if len(dark) else np.array([0, 0, 0], np.float32)
        k_ref_t = k[None, :]

    d = k - p
    dd = float(d @ d)
    if dd < 1e-4:  # 纸墨参考取成了同色：退回亮度轴
        d = LUMA * 255.0
        dd = float(d @ d)

    # 投影 t：c = p + t*d + 残差；t=0 纸，t=1 墨
    t = ((rgb_f - p[None, None, :]) @ d) / dd

    def t_of(col: np.ndarray) -> float:
        return float(((col - p) @ d) / dd)

    tp = [t_of(c) for c in p_ref_t]
    tk = [t_of(c) for c in k_ref_t]
    lo = float(np.percentile(np.asarray(tp, np.float32), 10)) if tp else -0.02
    hi = float(np.percentile(np.asarray(tk, np.float32), 90)) if tk else 1.0
    if hi - lo < 0.25:  # 参考区分度不足时给一个完整跨度
        lo, hi = min(lo, 0.0), max(hi, 1.0)

    alpha = np.clip((t - lo) / (hi - lo), 0.0, 1.0)

    # 软曲线 + 浅底抑制（平滑门槛，避免硬切）
    if abs(params.gamma - 1.0) > 1e-6:
        alpha = np.power(alpha, params.gamma, dtype=np.float32)
    if params.knee > 0.0:
        e0 = float(params.knee)
        e1 = e0 + float(params.knee_width)
        if e1 > e0:
            r = np.clip((alpha - e0) / (e1 - e0), 0.0, 1.0)
            gate = r * r * (3.0 - 2.0 * r)  # smoothstep：低于 e0 归零，高于 e1 不变
            alpha = alpha * gate
    alpha = np.clip(alpha, 0.0, 1.0).astype(np.float32)

    # ---- 彩色标注保护 -----------------------------------------------------
    chroma = rgb_f.max(axis=2) - rgb_f.min(axis=2)
    p_chroma = float(np.median(paper_cols.max(axis=1) - paper_cols.min(axis=1))) \
        if paper_cols is not None else 0.0
    cth = max(float(params.chroma_threshold), p_chroma + 16.0)
    color_mask = params.color_protect & (chroma > cth)

    if params.color_protect:
        # 彩色像素按饱和度补一个覆盖度，确保红/蓝批注不会被中性墨轴压低
        ac = np.clip((chroma - (p_chroma + 12.0)) / 60.0, 0.0, 1.0)
        alpha = np.where(color_mask, np.maximum(alpha, ac), alpha).astype(np.float32)

    # ---- 建议导出颜色 -----------------------------------------------------
    # 中性像素：直接用纯墨参考色（淡铅笔在这套模型里=低覆盖的墨，
    # 合成回白纸/原纸都能得到对应灰度）。
    # 彩色像素：按混合模型反解它自己的墨色 k_col = (c-(1-a)P)/a。
    out_rgb = np.broadcast_to(k.astype(np.uint8), (h, w, 3)).copy()
    if np.any(color_mask):
        a_safe = np.maximum(alpha, 0.15)[..., None]
        fg = (rgb_f - (1.0 - alpha[..., None]) * p[None, None, :]) / a_safe
        fg = np.clip(fg, 0.0, 255.0).astype(np.uint8)
        out_rgb[color_mask] = fg[color_mask]

    confidence = np.clip(1.0 - 2.0 * np.minimum(alpha, 1.0 - alpha), 0.0, 1.0) \
        .astype(np.float32)

    return Matte(
        alpha=alpha,
        out_rgb=out_rgb,
        t=t.astype(np.float32),
        p_color=tuple(int(round(v)) for v in p),  # type: ignore[arg-type]
        k_color=tuple(int(round(v)) for v in k),  # type: ignore[arg-type]
        color_mask=color_mask.astype(bool),
        confidence=confidence,
    )


def leave_one_out_sensitivity(rgb: np.ndarray, refs: Sequence[Ref],
                             params: CleanParams) -> np.ndarray:
    """逐个关掉启用的参考，alpha 的最大变动幅度（存疑信号之一）。"""
    enabled = [r for r in refs if r.enabled]
    if len(enabled) < 3:
        return np.zeros(rgb.shape[:2], dtype=np.float32)
    base = estimate_matte(rgb, refs, params).alpha
    sens = np.zeros_like(base)
    for ref in enabled:
        sub = [r for r in refs if r.id != ref.id]
        a2 = estimate_matte(rgb, sub, params).alpha
        sens = np.maximum(sens, np.abs(base - a2))
    return sens


# ---------------------------------------------------------------------------
# 选区规则栅格化与仲裁
# ---------------------------------------------------------------------------

def rasterize_shape(shape: dict[str, Any], h: int, w: int,
                    feather: float = 0.9) -> np.ndarray:
    """把规则形状栅格化为 [0,1] 覆盖掩码。

    支持：
    - {'type':'rect', 'rect':[x0,y0,x1,y1]}
    - {'type':'stroke', 'points':[[x,y],...], 'width':float}（圆头画笔）
    """
    mask_img = Image.new("L", (w, h), 0)
    draw = ImageDraw.Draw(mask_img)
    stype = shape.get("type", "rect")

    if stype == "rect":
        x0, y0, x1, y1 = [float(v) for v in shape["rect"]]
        draw.rectangle([x0, y0, x1, y1], fill=255)
    elif stype in ("stroke", "brush"):
        pts = [(float(p[0]), float(p[1])) for p in shape.get("points", [])]
        width = max(1.0, float(shape.get("width", 8.0)))
        if not pts:
            return np.zeros((h, w), np.float32)
        if len(pts) == 1:
            x, y = pts[0]
            r = width / 2.0
            draw.ellipse([x - r, y - r, x + r, y + r], fill=255)
        else:
            draw.line(pts, fill=255, width=int(round(width)), joint="curve")
            r = width / 2.0
            for x, y in (pts[0], pts[-1]):  # 圆头
                draw.ellipse([x - r, y - r, x + r, y + r], fill=255)
    elif stype == "ellipse":
        x0, y0, x1, y1 = [float(v) for v in shape["bbox"]]
        width = max(1.0, float(shape.get("width", 3.0)))
        draw.ellipse([x0, y0, x1, y1], outline=255, width=int(round(width)))
    else:
        raise ValueError(f"未知选区形状: {stype!r}")

    if feather > 0:
        mask_img = mask_img.filter(ImageFilter.GaussianBlur(feather))
    return np.asarray(mask_img, dtype=np.float32) / 255.0


def apply_rules(alpha: np.ndarray, rules: Sequence[Rule],
                h: int, w: int, policy: str = "keep_wins",
                keep_strength: float = 0.75) -> FinalMatte:
    """把启用的保留 / 擦除规则叠加到估计 alpha 上。

    policy:
    - keep_wins  : 交叠处保留规则压过擦除（默认，保护指定淡线）
    - erase_wins : 交叠处擦除压过保留
    - last_wins  : 按规则创建顺序，后画的规则生效
    """
    a = alpha.astype(np.float32).copy()
    keep_mask = np.zeros((h, w), np.float32)
    erase_mask = np.zeros((h, w), np.float32)
    masks: dict[str, np.ndarray] = {}

    enabled = [r for r in rules if r.enabled]
    for rule in enabled:
        m = rasterize_shape(rule.shape, h, w)
        masks[rule.id] = m
        if rule.kind == "keep":
            keep_mask = np.maximum(keep_mask, m)
        elif rule.kind == "erase":
            erase_mask = np.maximum(erase_mask, m)

    overlap_mask = (keep_mask > 0.5) & (erase_mask > 0.5)

    if policy == "last_wins":
        for rule in sorted(enabled, key=lambda r: (r.order, r.id)):
            m = masks[rule.id]
            if rule.kind == "keep":
                a = np.maximum(a, m * float(keep_strength))
            else:
                a = a * (1.0 - m)
    elif policy == "erase_wins":
        keep_eff = keep_mask * (1.0 - erase_mask)
        erase_eff = erase_mask
        a = a * (1.0 - erase_eff)
        a = np.maximum(a, keep_eff * float(keep_strength))
    else:  # keep_wins
        erase_eff = erase_mask * (1.0 - keep_mask)
        keep_eff = keep_mask
        a = a * (1.0 - erase_eff)
        a = np.maximum(a, keep_eff * float(keep_strength))

    return FinalMatte(
        alpha=np.clip(a, 0.0, 1.0).astype(np.float32),
        keep_mask=keep_mask,
        erase_mask=erase_mask,
        overlap_mask=overlap_mask,
        policy=policy,
    )


POLICY_LABELS = {
    "keep_wins": "保留优先：交叠处「保留淡线」压过「擦除区域」",
    "erase_wins": "擦除优先：交叠处「擦除纸纹」压过「保留淡线」",
    "last_wins": "后画优先：按选区创建顺序，后画的规则生效",
}


# ---------------------------------------------------------------------------
# 可疑像素检测：疑似双重扣边（灰圈）与存疑像素
# ---------------------------------------------------------------------------

def _dilate(mask: np.ndarray, radius: int) -> np.ndarray:
    size = 2 * radius + 1
    img = Image.fromarray((mask.astype(np.uint8) * 255), mode="L")
    out = img.filter(ImageFilter.MaxFilter(size))
    return np.asarray(out, dtype=np.uint8) > 0


def detect_issues(rgb: np.ndarray, final_alpha: np.ndarray,
                  matte: Matte | None = None,
                  refs: Sequence[Ref] | None = None,
                  params: CleanParams | None = None) -> Issues:
    """返回两类标记掩码。

    double_edge（疑似双重扣边 / 残留浅灰圈）：
        紧贴高覆盖墨核外侧、低-中 alpha、中性灰、亮度偏浅的环带像素。
        真正的细淡铅笔线通常旁边没有不透明墨核，不会被误标。
    doubtful（存疑）：
        关掉任一参考后 alpha 明显跳动（参考依赖强），
        或颜色偏离纸↔墨混合轴（说不通的颜色 / 噪点）。
    """
    if params is None:
        params = CleanParams()
    c = rgb.astype(np.float32)
    h, w = final_alpha.shape
    lum = c @ LUMA
    chroma = c.max(axis=2) - c.min(axis=2)

    core = final_alpha >= 0.78
    core_near = _dilate(core, radius=1)   # 紧贴墨核的正常抗锯齿带
    core_outer = _dilate(core, radius=7)  # 浅灰圈可能延伸到的范围

    # 疑似双重扣边：正常硬边/AA 带之外、低覆盖、偏亮的中性灰环。
    # 细淡铅笔线旁边没有不透明墨核，不会进入这个环带判定。
    fringe = (
        (final_alpha >= 0.04)
        & (final_alpha <= 0.34)
        & (chroma < 24.0)
        & core_outer
        & (~core_near)
        & (lum > 165.0)
        & (lum < 240.0)
    )

    if refs is not None:
        sens = leave_one_out_sensitivity(rgb, refs, params)
    else:
        sens = np.zeros((h, w), np.float32)

    if matte is not None:
        p = np.asarray(matte.p_color, dtype=np.float32)
        k = np.asarray(matte.k_color, dtype=np.float32)
        d = k - p
        dd = float(d @ d) or 1.0
        t_clip = np.clip(matte.t, 0.0, 1.0)[..., None]
        axis_point = p[None, None, :] + t_clip * d[None, None, :]
        axis_residual = np.sqrt(((c - axis_point) ** 2).sum(axis=2)).astype(np.float32)
        color_core = matte.color_mask & (final_alpha > 0.55)
        doubtful = (
            (sens > float(params.marker_sensitivity))
            | ((axis_residual > 20.0)
               & (final_alpha > 0.08)
               & (final_alpha < 0.95)
               & (~color_core))
        )
    else:
        axis_residual = np.zeros((h, w), np.float32)
        doubtful = sens > float(params.marker_sensitivity)

    # 标记只针对画面里确实有墨感的像素，避免把纯纸噪点全标成存疑
    doubtful = doubtful & (final_alpha > 0.05)
    fringe = fringe & (final_alpha > 0.0)

    return Issues(
        double_edge=fringe.astype(bool),
        doubtful=doubtful.astype(bool),
        sensitivity=sens,
        axis_residual=axis_residual,
    )


def flag_summary(issues: Issues) -> dict[str, int]:
    return {
        "double_edge_pixels": int(issues.double_edge.sum()),
        "doubtful_pixels": int(issues.doubtful.sum()),
    }
