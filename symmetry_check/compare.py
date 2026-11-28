"""两半的有效区域比较。

原则（对应需求 2）：只在 *两边都不透明* 的位置比颜色；裁去的缺口和
本来就透明的位置不参与差异统计，而是单独标记为“无法比较”。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from collections import deque
import numpy as np

from .geometry import Axis
from .imaging import reflect_image, image_center, alpha_mask


@dataclass
class MissingRegion:
    """一块“找不到镜像对应”的连通区域。

    kind 区分三种本质不同的情况：

    * ``missing``：真缺块——该位置本应有内容（沿轴反射回去落在有效
      内容上），现在是空的；
    * ``footprint``：缺口的镜像脚印——另一侧缺块在这一侧的投影，
      不是新的缺陷，避免同一块缺口被报成两边各缺一次；
    * ``clipping``：贴画面边缘，可能是画面外截断而非缺角。
    """

    side: str                 # "+n" 或 "-n"（θ≈0 时分别为右、左）
    area: int                 # 像素数
    centroid: tuple[float, float]
    touches_border: bool      # 贴边：可能是画面外截断，不一定是真缺角
    kind: str = "missing"

    def as_dict(self) -> dict:
        return {"side": self.side, "area_px": self.area,
                "centroid": [round(v, 2) for v in self.centroid],
                "touches_border": self.touches_border,
                "kind": self.kind}


@dataclass
class CompareResult:
    axis: Axis
    valid_both: np.ndarray            # 两边都不透明、可比较的位置
    only_pos: np.ndarray              # 仅 +n 侧有内容
    only_neg: np.ndarray              # 仅 -n 侧有内容
    rgb_diff: np.ndarray              # 每像素平均色差（0..255），其余位置为 0
    diff_vis: np.ndarray              # 彩色差异可视化（RGB uint8）
    diff_trim_mean: float
    diff_median: float
    diff_max: float
    diff_p95: float                   # 95 百分位色差，抗边缘插值尖刺
    coverage: float                   # 可比较像素 / 原图有效像素
    kind_mask: np.ndarray | None = None   # 每像素类别：missing/footprint/clipping，其余为 ""
    missing: list[MissingRegion] = field(default_factory=list)

    def symmetry_verdict(self, diff_limit: float = 18.0,
                         diff_p95_limit: float = 45.0,
                         missing_ratio_limit: float = 0.06,
                         coverage_limit: float = 0.5) -> tuple[str, str]:
        """显式对称判定，不靠全图低对比度放行。

        fail   —— 平均/高分位色差超标，或单边无对应内容超过阈值；
        warn   —— 指标临界，或存在不贴边的内部缺口；
        pass   —— 色差与单边比例都小且覆盖充分。
        用 95 百分位而非绝对最大值，避免边缘半透明像素的重采样尖刺
        把严格对称图误判成不对称。
        """
        missing_ratio = (self.only_pos.sum() + self.only_neg.sum()) / max(
            int((self.valid_both | self.only_pos | self.only_neg).sum()), 1)
        if self.coverage < coverage_limit:
            return "fail", f"覆盖率仅 {self.coverage:.1%}"
        if (self.diff_trim_mean > diff_limit
                or self.diff_p95 > diff_p95_limit
                or missing_ratio > missing_ratio_limit):
            return "fail", (f"色差均值 {self.diff_trim_mean:.1f}、"
                            f"P95 {self.diff_p95:.1f}/255，"
                            f"单边比例 {missing_ratio:.1%}")
        interior = [m for m in self.missing
                    if m.kind == "missing" and not m.touches_border]
        # 只有“有分量”的内部缺块才拉低结论；几十个像素的轮廓抗锯齿碎片
        # 仍在 JSON/差异图里可见，但不足以把对称图判成 warn。
        significant = [m for m in interior
                       if m.area >= max(120, 0.003 * self.valid_both.size)]
        # 中等色差（至少 3/255，避免 trim≈0 时触发 0>0 类边界）才给 warn
        if significant or self.diff_trim_mean > max(3.0, diff_limit * 0.55):
            return "warn", (f"色差 {self.diff_trim_mean:.1f}/255，"
                            f"显著内部真缺块 {len(significant)} 个，建议人工复核")
        return "pass", (f"色差 {self.diff_trim_mean:.1f}/255，"
                        f"单边比例 {missing_ratio:.1%}，覆盖 {self.coverage:.1%}")

    def point_status(self, x: float, y: float,
                     center: np.ndarray) -> dict:
        """需求 3：查询一个点的两侧读数与可比性。"""
        xi, yi = int(round(x)), int(round(y))
        h, w = self.valid_both.shape
        if not (0 <= xi < w and 0 <= yi < h):
            return {"comparable": False, "reason": "点在画面外"}
        rx, ry = self.axis.reflect_points([[x, y]], center)[0]
        rxi, ryi = int(round(rx)), int(round(ry))
        mirrored_in = 0 <= rxi < w and 0 <= ryi < h
        out: dict = {
            "point": [round(x, 2), round(y, 2)],
            "mirrored_point": [round(float(rx), 2), round(float(ry), 2)],
            "mirrored_in_frame": mirrored_in,
        }
        if not mirrored_in:
            out.update(comparable=False, reason="镜像点落在画面外，无法比较")
            return out
        a = self.only_pos | self.only_neg
        if self.valid_both[yi, xi]:
            out.update(
                comparable=True,
                color_diff=float(self.rgb_diff[yi, xi]),
            )
        elif a[yi, xi]:
            side = "+n" if self.only_pos[yi, xi] else "-n"
            kind = (self.kind_mask[yi, xi] if self.kind_mask is not None
                    else "") or "单边"
            kind_zh = {"missing": "真缺块", "footprint": "镜像脚印",
                       "clipping": "贴边截断"}.get(kind, kind)
            out.update(comparable=False,
                       reason=f"{side} 侧该位置无对应内容（{kind_zh}），无法比较")
        else:
            out.update(comparable=False, reason="该位置两侧均透明，无内容可比")
        return out

    def metrics(self) -> dict:
        verdict, reason = self.symmetry_verdict()
        return {
            "axis": {"theta_deg": self.axis.theta_deg,
                     "offset_px": self.axis.offset},
            "symmetry_verdict": verdict,
            "symmetry_verdict_reason": reason,
            "diff_trim_mean_0_255": round(self.diff_trim_mean, 3),
            "diff_median_0_255": round(self.diff_median, 3),
            "diff_max_0_255": round(float(self.diff_max), 3),
            "diff_p95_0_255": round(float(self.diff_p95), 3),
            "coverage_valid_over_src": round(self.coverage, 4),
            "missing_regions": [m.as_dict() for m in self.missing],
        }


def _label_components(mask: np.ndarray, min_area: int,
                      ) -> list[tuple[int, tuple[float, float], bool, np.ndarray]]:
    """4-连通域标记（不依赖 scipy）。

    返回 (面积, 质心(x,y), 是否贴边, 组件掩膜)。
    """
    h, w = mask.shape
    seen = np.zeros_like(mask, dtype=bool)
    comps = []
    ys, xs = np.nonzero(mask)
    for sy, sx in zip(ys.tolist(), xs.tolist()):
        if seen[sy, sx]:
            continue
        q = deque([(sy, sx)])
        seen[sy, sx] = True
        comp_mask = np.zeros_like(mask)
        area = 0
        sum_y = sum_x = 0
        border = False
        while q:
            y, x = q.popleft()
            comp_mask[y, x] = True
            area += 1
            sum_y += y
            sum_x += x
            if y == 0 or x == 0 or y == h - 1 or x == w - 1:
                border = True
            for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                ny, nx = y + dy, x + dx
                if (0 <= ny < h and 0 <= nx < w
                        and mask[ny, nx] and not seen[ny, nx]):
                    seen[ny, nx] = True
                    q.append((ny, nx))
        if area >= min_area:
            comps.append((area, (sum_x / area, sum_y / area),
                          border, comp_mask))
    return comps


def _diff_to_color(d: np.ndarray, strong: float) -> np.ndarray:
    """色差 -> 绿(0) 黄(strong/2) 红(strong 以上)。"""
    t = np.clip(d / max(strong, 1e-6), 0, 1)
    rgb = np.zeros((*d.shape, 3), dtype=np.float64)
    # 绿 -> 黄：红通道 0->1
    lo = t <= 0.5
    rgb[..., 0] = np.where(lo, t * 2, 1.0)
    rgb[..., 1] = 1.0
    # 黄 -> 红：绿通道 1->0
    rgb[..., 1] = np.where(lo, 1.0, 1.0 - (t - 0.5) * 2)
    rgb[..., 2] = 0.0
    return (rgb * 255).astype(np.uint8)


def compare(img: np.ndarray, axis: Axis, *,
            alpha_thresh: int = 16,
            diff_strong: float = 60.0,
            min_missing_area: int = 30,
            center: np.ndarray | None = None) -> CompareResult:
    """沿 axis 把图折过来，按有效位置比较两半。"""
    if center is None:
        center = image_center(img)
    h, w = img.shape[:2]
    mir = reflect_image(img, axis, center)

    m_src = alpha_mask(img, alpha_thresh)
    m_mir = alpha_mask(mir, alpha_thresh)
    both = m_src & m_mir
    # 几何含义（p 为当前像素，R 为沿轴反射，n 为法向）：
    #   m_mir(p)=1 ⇔ 源在 R(p) 处有内容。
    #   mm & ~ms：R(p) 有内容而 p 为空——p 的对侧有一块找不到对应，
    #             即缺口在 -sign_n(p) 侧。数值验证：+n 侧缺口由
    #             (mm&~ms) 且 sign_n(p)>0 的像素检出（IoU≈0.99）。
    yy, xx = np.mgrid[0:h, 0:w]
    n = axis.normal()
    p0 = axis.point_on(center)
    side_sign = (xx - p0[0]) * n[0] + (yy - p0[1]) * n[1]
    # 直接按“缺口所在侧”命名，后续逻辑不再需要反向理解
    gap_pos = (m_mir & ~m_src) & (side_sign > 0)   # +n 侧缺块
    gap_neg = (m_src & ~m_mir) & (side_sign < 0)   # -n 侧缺块
    only_pos, only_neg = gap_pos, gap_neg

    rgb_a = img[..., :3].astype(np.float64)
    rgb_b = mir[..., :3].astype(np.float64)
    diff = np.abs(rgb_a - rgb_b).mean(axis=2)
    diff = np.where(both, diff, 0.0)

    if both.any():
        vals = diff[both]
        keep = max(1, int(round(len(vals) * 0.85)))  # 去掉最大 15% 抗缺角干扰
        trim = float(np.sort(vals)[:keep].mean())
        med = float(np.median(vals))
        mx = float(vals.max())
        # 95 百分位：过滤边缘半透明像素重采样产生的零星尖刺，
        # 又能抓住成区域的明显不对称（不对称对照该值仍 >100）
        p95 = float(np.percentile(vals, 95))
    else:
        trim = med = mx = p95 = float("nan")
    coverage = float(both.sum() / max(m_src.sum(), 1))

    missing: list[MissingRegion] = []
    comp_masks: list[tuple[str, np.ndarray, str]] = []
    # 对每个单边块，把它的像素沿轴反射回去：落点大多在有效内容上 →
    # 真缺块（本应有东西）；落点大多也为空 → 只是另一侧缺口的镜像脚印。
    for mask, side in ((only_pos, "+n"), (only_neg, "-n")):
        for area, centroid, border, comp_mask in _label_components(
                mask, min_missing_area):
            ys, xs = np.nonzero(comp_mask)
            pts = np.column_stack([xs, ys]).astype(float)
            back = axis.reflect_points(pts, center)
            bx = np.rint(back[:, 0]).astype(int)
            by = np.rint(back[:, 1]).astype(int)
            in_frame = (bx >= 0) & (bx < w) & (by >= 0) & (by < h)
            if in_frame.mean() < 0.5:
                kind = "clipping"      # 反射后大多飞出画面，属于边缘截断
            else:
                hits = m_src[by[in_frame], bx[in_frame]].mean()
                kind = "missing" if hits >= 0.5 else "footprint"
            if border and kind != "missing":
                kind = "clipping"
            missing.append(MissingRegion(
                side=side, area=area,
                centroid=(float(centroid[0]), float(centroid[1])),
                touches_border=border, kind=kind))
            comp_masks.append((side, comp_mask, kind))
    missing.sort(key=lambda m: -m.area)

    # 彩色可视化：无内容=深灰；真缺块=蓝；镜像脚印=暗青；贴边截断=橙；
    # 可比较位置按色差 绿→黄→红 上色
    color_by_kind = {"missing": (40, 90, 220),
                     "footprint": (40, 150, 150),
                     "clipping": (225, 150, 40)}
    vis = np.full((h, w, 3), 30, dtype=np.uint8)
    kind_mask = np.full((h, w), "", dtype=object)
    for side, comp_mask, kind in comp_masks:
        vis[comp_mask] = color_by_kind[kind]
        kind_mask[comp_mask] = kind
    if both.any():
        vis[both] = _diff_to_color(diff[both], diff_strong)

    return CompareResult(
        axis=axis, valid_both=both, only_pos=only_pos, only_neg=only_neg,
        rgb_diff=diff, diff_vis=vis,
        diff_trim_mean=trim, diff_median=med, diff_max=mx, diff_p95=p95,
        coverage=coverage, kind_mask=kind_mask, missing=missing)
