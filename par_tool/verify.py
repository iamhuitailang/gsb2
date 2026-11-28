"""成片回读核对(需求 5): 重新 ffprobe + 解码像素, 而非只看预览页面。

核对项:
1. 输出像素尺寸与取整方案一致、SAR 标记为显式 1:1;
2. 帧数与源片一致, 首尾帧运动标记落在显示坐标系推算的预期位置;
3. 有 SAR 标记的样片: 显示空间的圆在成片中仍是圆、方格仍为正方形;
4. 无 SAR 标记的样片: 工具只能按默认 1:1 解释, 成片应忠实保留存储像素的
   几何形状(圆的椭圆度与源帧一致), 这正是"默认值"语义的可验证证据;
5. 四边色标齐全(无裁切)、帧序正确。
"""

from __future__ import annotations

import fractions
from dataclasses import asdict, dataclass, field
from pathlib import Path

from .detect import analyze_clip
from .frames import extract_all_frames
from .geometry import NormalizePlan
from .probe import probe
from .render import MARKER_SIZE, SampleSpec, marker_position

# 判定阈值(留足 H.264 有损压缩、两次重采样与偶数取整的余量)。
TOL_RATIO = 0.10       # 圆包围盒比、网格高/宽间距比
TOL_RMSE = 0.12        # 圆拟合 RMSE / 半径
TOL_MARKER_PX = 5.0    # 运动标记质心偏差(像素)


@dataclass
class Check:
    name: str
    ok: bool
    detail: str


@dataclass
class VerifyReport:
    file: str
    checks: list[Check] = field(default_factory=list)

    @property
    def passed(self) -> bool:
        return all(c.ok for c in self.checks)

    def add(self, name: str, ok: bool, detail: str) -> None:
        self.checks.append(Check(name, ok, detail))

    def to_dict(self) -> dict:
        return {"file": self.file, "passed": self.passed, "checks": [asdict(c) for c in self.checks]}


def _expected_marker(spec: SampleSpec, frame_idx: int, out_w: int, out_h: int) -> tuple[float, float]:
    """作画(显示)坐标系中的标记质心, 按全画面映射换算到输出像素坐标。"""
    art_w, art_h = spec.artwork_size
    top_left_x, top_left_y = marker_position(frame_idx, spec.frame_count, art_w, art_h)
    cx_art = top_left_x + MARKER_SIZE / 2.0
    cy_art = top_left_y + MARKER_SIZE / 2.0
    return cx_art * out_w / art_w, cy_art * out_h / art_h


def verify_output(
    dst: str | Path,
    plan: NormalizePlan,
    spec: SampleSpec | None = None,
    src_frame_count: int | None = None,
    source_circle_bbox_ratio: float | None = None,
    source_grid_ratio: float | None = None,
) -> VerifyReport:
    """对规范化成片做完整回读核对。"""
    dst = Path(dst)
    rep = VerifyReport(str(dst))

    # ---- 1. 重新 ffprobe(完全独立的一次读取) ----
    info = probe(dst)
    g = info["geometry"]
    rep.add(
        "输出尺寸与取整方案一致",
        g.width == plan.out_width and g.height == plan.out_height,
        f"probe={g.width}x{g.height}, 计划={plan.out_width}x{plan.out_height}",
    )
    sar_ok = g.sar == fractions.Fraction(1, 1) and g.sar_source == "stream"
    rep.add(
        "SAR 显式标记为 1:1 方形像素",
        sar_ok,
        f"probe SAR={g.sar} (来源={g.sar_source}, 原始字段={info['sar_raw']!r})",
    )
    if src_frame_count is not None and info["frame_count"] is not None:
        rep.add(
            "帧数与源片一致",
            info["frame_count"] == src_frame_count,
            f"源={src_frame_count} 帧, 成片={info['frame_count']} 帧",
        )
    elif info["frame_count"] is not None:
        rep.add("帧数可读", True, f"成片={info['frame_count']} 帧")

    # ---- 2. 解码全部帧做像素级检测 ----
    frames = extract_all_frames(dst, g.width, g.height)
    rep.add(
        "解码帧数与 probe 一致",
        frames.shape[0] == (info["frame_count"] or frames.shape[0]),
        f"解码得到 {frames.shape[0]} 帧, 尺寸 {frames.shape[2]}x{frames.shape[1]}",
    )
    det = analyze_clip(frames)

    marked = spec is None or spec.marked

    # ---- 3. 圆度/椭圆度 ----
    if marked:
        for tag, circle in (("首帧", det["circle_first"]), ("尾帧", det["circle_last"])):
            ratio_ok = abs(circle["bbox_ratio"] - 1.0) <= TOL_RATIO
            rmse_ok = circle["rmse_ratio"] <= TOL_RMSE
            rep.add(
                f"{tag}显示圆仍为正圆(包围盒比)",
                ratio_ok,
                f"高/宽={circle['bbox_ratio']:.4f}(目标 1.0±{TOL_RATIO}), "
                f"包围盒={circle['bbox_size'][0]:.1f}x{circle['bbox_size'][1]:.1f}",
            )
            rep.add(
                f"{tag}圆拟合残差",
                rmse_ok,
                f"RMSE/半径={circle['rmse_ratio']:.4f}(阈值 {TOL_RMSE}), 半径={circle['radius']:.2f}px",
            )
    else:
        # 无 SAR 标记: 规范化按默认 1:1 只做尺寸取整, 存储形状必须被忠实保留。
        for tag, circle in (("首帧", det["circle_first"]), ("尾帧", det["circle_last"])):
            ok = (
                source_circle_bbox_ratio is not None
                and abs(circle["bbox_ratio"] - source_circle_bbox_ratio) <= TOL_RATIO
            )
            rep.add(
                f"{tag}无标记样片忠实保留存储椭圆度(默认1:1)",
                ok,
                f"成片高/宽={circle['bbox_ratio']:.4f}, 源存储帧={source_circle_bbox_ratio:.4f}",
            )

    # ---- 4. 网格 ----
    grid = det["grid"]
    if not grid["found"]:
        rep.add("网格间距检测", False, "未检测到网格线")
    elif marked:
        rep.add(
            "方格仍为正方形(纵/横间距比)",
            abs(grid["cell_ratio"] - 1.0) <= TOL_RATIO,
            f"ratio={grid['cell_ratio']:.4f}, 横间距={grid['spacing_x']:.1f}px, "
            f"纵间距={grid['spacing_y']:.1f}px",
        )
    else:
        ok = source_grid_ratio is not None and abs(grid["cell_ratio"] - source_grid_ratio) <= TOL_RATIO
        rep.add(
            "无标记样片网格比例与源存储帧一致",
            ok,
            f"成片={grid['cell_ratio']:.4f}, 源存储帧={source_grid_ratio:.4f}",
        )

    # ---- 5. 四边色标: 证明没有裁掉任何像素 ----
    for edge, r in det["edges"].items():
        rep.add(
            f"{edge}边色标存在(无裁切)",
            r["present"],
            f"最强色={r['best_rgb']}, 中位色={r['median_rgb']}, 期望色相={r['want_rgb']}",
        )

    # ---- 6. 首尾运动标记位置 ----
    if spec is not None:
        for frame_idx, tag, measured in (
            (0, "首帧", det["marker_first"]),
            (spec.frame_count - 1, "尾帧", det["marker_last"]),
        ):
            ex, ey = _expected_marker(spec, frame_idx, g.width, g.height)
            if measured is None:
                rep.add(f"{tag}运动标记可定位", False, "未检测到红色标记")
                continue
            err = ((measured[0] - ex) ** 2 + (measured[1] - ey) ** 2) ** 0.5
            rep.add(
                f"{tag}运动标记落在预期显示位置",
                err <= TOL_MARKER_PX,
                f"实测=({measured[0]:.2f},{measured[1]:.2f}), "
                f"预期=({ex:.2f},{ey:.2f}), 偏差={err:.2f}px",
            )
        if det["marker_first"] and det["marker_last"]:
            dx = det["marker_last"][0] - det["marker_first"][0]
            dy = det["marker_last"][1] - det["marker_first"][1]
            rep.add(
                "标记首->尾沿对角线推进(帧序正确)",
                dx > 2 and dy > 2,
                f"位移=({dx:.2f}, {dy:.2f}) px",
            )

    return rep
