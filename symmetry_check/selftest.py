"""无界面自检（需求 4 的程序化核对）。

用带固定标记的合成图验证：

1. 旋转版：估到的角度/位置与标记点对反推的真实轴一致；
2. 缺角版：轴仍估得准，且报出的缺口与真实抹除区域吻合（含所在侧）；
3. 不对称对照：色差显著高于对称图，不会因为“整图差异很小”被放过；
4. 近空图：内容太少时返回 insufficient 而不是硬给一条轴。
"""

from __future__ import annotations

import os
import numpy as np

from .synthetic import build_all, build_base, make_rotated, make_notched
from .axisfit import fit_axis
from .compare import compare
from .export import save_report


def _region_iou(a: np.ndarray, b: np.ndarray) -> float:
    inter = np.count_nonzero(a & b)
    union = np.count_nonzero(a | b)
    return inter / union if union else 0.0


def run(outdir: str, angle: float = 8.0,
        theta_tol: float = 1.0, offset_tol: float = 6.0,
        diff_gap: float = 15.0) -> bool:
    os.makedirs(outdir, exist_ok=True)
    ok = True
    records = []

    def check(name: str, cond: bool, detail: str):
        nonlocal ok
        ok = ok and cond
        records.append((name, cond, detail))
        print(f"[{'PASS' if cond else 'FAIL'}] {name} — {detail}")

    # ---- 0. 严格对称基础图：应判 pass 并导出全套可视化 ----
    base0 = build_base()
    base0.save(os.path.join(outdir, f"{base0.name}.png"))
    f_base = fit_axis(base0.image)
    if f_base.best:
        res_base = compare(base0.image, f_base.best.axis,
                           center=base0.center)
        save_report(base0.image, res_base,
                    os.path.join(outdir, f"{base0.name}"),
                    center=base0.center)
        v_base, why_base = res_base.symmetry_verdict()
        check("base/verdict-pass", v_base == "pass",
              f"严格对称基础图判定={v_base}（{why_base}）")

    # ---- 1. 旋转版：角度与位置 ----
    rot = make_rotated(angle)
    rot.save(os.path.join(outdir, f"{rot.name}.png"))
    f_rot = fit_axis(rot.image)
    ta = rot.true_axis
    check("rotated/fit-available", f_rot.best is not None, f_rot.reason)
    if f_rot.best:
        est = f_rot.best.axis
        d_th = abs(est.theta_deg - ta.theta_deg)
        d_off = abs(est.offset - ta.offset)
        check("rotated/theta", d_th <= theta_tol,
              f"估计 θ={est.theta_deg:+.3f}°，真值 {ta.theta_deg:+.3f}°，"
              f"偏差 {d_th:.3f}°（容差 {theta_tol}°）")
        check("rotated/offset", d_off <= offset_tol,
              f"估计 offset={est.offset:+.2f}px，真值 {ta.offset:+.2f}px，"
              f"偏差 {d_off:.2f}px（容差 {offset_tol}px）")
        res_rot = compare(rot.image, est, center=rot.center)
        check("rotated/low-diff", res_rot.diff_trim_mean < 8.0,
              f"对称图可比较区平均色差 {res_rot.diff_trim_mean:.2f}/255")
        v_rot, why_rot = res_rot.symmetry_verdict()
        check("rotated/verdict-pass", v_rot == "pass",
              f"严格对称图判定={v_rot}（{why_rot}），要求 pass")
        save_report(rot.image, res_rot,
                    os.path.join(outdir, f"{rot.name}"),
                    center=rot.center,
                    extra={"true_axis": {"theta_deg": ta.theta_deg,
                                         "offset_px": ta.offset}})

    # ---- 2. 缺角版：轴 + 真实缺口 ----
    notch = make_notched(angle)
    notch.save(os.path.join(outdir, f"{notch.name}.png"))
    f_no = fit_axis(notch.image)
    check("notched/fit-available", f_no.best is not None, f_no.reason)
    if f_no.best:
        est = f_no.best.axis
        d_th = abs(est.theta_deg - ta.theta_deg)
        d_off = abs(est.offset - ta.offset)
        check("notched/theta", d_th <= theta_tol,
              f"偏差 {d_th:.3f}°（真值 {ta.theta_deg:+.3f}°）")
        check("notched/offset", d_off <= offset_tol,
              f"偏差 {d_off:.2f}px（真值 {ta.offset:+.2f}px）")
        res_no = compare(notch.image, est, center=notch.center)
        save_report(notch.image, res_no,
                    os.path.join(outdir, f"{notch.name}"),
                    center=notch.center,
                    extra={"true_axis": {"theta_deg": ta.theta_deg,
                                         "offset_px": ta.offset},
                           "true_missing_px": int(notch.missing_mask.sum()),
                           "true_missing_side": notch.missing_side})

        # 比较器报出的单边块（only_pos/only_neg）应覆盖真实缺口
        side_mask = (res_no.only_pos if notch.missing_side == "+n"
                     else res_no.only_neg)
        iou = _region_iou(notch.missing_mask, side_mask)
        check("notched/missing-region", iou >= 0.8,
              f"真实缺口与检出单边区域 IoU={iou:.3f}（阈值 0.8）")
        sides = {m.side for m in res_no.missing}
        check("notched/missing-side", notch.missing_side in sides,
              f"真实侧 {notch.missing_side}，检出侧 {sorted(sides)}")
        true_n = int(notch.missing_mask.sum())
        rep_n = int(side_mask.sum())
        check("notched/missing-area", abs(rep_n - true_n) / max(true_n, 1) <= 0.2,
              f"真实 {true_n}px，检出 {rep_n}px")

        # 真缺口 vs 镜像脚印：大块只应有一个 missing，对侧等大块必须是 footprint，
        # 不能把同一块缺口报成两边各缺一次
        real = [m for m in res_no.missing if m.kind == "missing"]
        foot = [m for m in res_no.missing if m.kind == "footprint"]
        big_real = [m for m in real if m.area > 0.5 * true_n]
        check("notched/exactly-one-real-gap", len(big_real) == 1
              and big_real[0].side == notch.missing_side,
              f"真缺块 {[(m.side, m.area) for m in big_real]}，"
              f"脚印 {[(m.side, m.area) for m in foot]}")
        check("notched/footprint-paired",
              any(m.side != notch.missing_side
                  and abs(m.area - big_real[0].area) / big_real[0].area < 0.15
                  for m in foot),
              "对侧存在面积相近的镜像脚印且未被计为真缺块")
        v_no, why_no = res_no.symmetry_verdict()
        check("notched/verdict-fail", v_no == "fail",
              f"缺角图显式判定={v_no}（{why_no}），要求 fail")

        # 缺口位置必须被标记为不可比，而不是算色差
        ys, xs = np.nonzero(notch.missing_mask)
        mid = len(ys) // 2
        st = res_no.point_status(float(xs[mid]), float(ys[mid]),
                                 notch.center)
        check("notched/point-uncomparable",
              not st["comparable"], str(st))

    # ---- 3. 不对称对照：必须显著更差 ----
    base = build_base()
    asym = next(s for s in build_all(angle) if s.name == "asymmetric_control")
    asym.save(os.path.join(outdir, f"{asym.name}.png"))
    f_as = fit_axis(asym.image)
    check("asymmetric/fit-available", f_as.best is not None, f_as.reason)
    if f_as.best and f_rot.best:
        res_as = compare(asym.image, f_as.best.axis, center=asym.center)
        v_as, why_as = res_as.symmetry_verdict()
        save_report(asym.image, res_as,
                    os.path.join(outdir, f"{asym.name}"),
                    center=asym.center)
        gap = res_as.diff_trim_mean - res_rot.diff_trim_mean
        check("asymmetric/clearly-worse", gap >= diff_gap,
              f"对称图色差 {res_rot.diff_trim_mean:.2f}，"
              f"不对称图 {res_as.diff_trim_mean:.2f}，差距 {gap:.2f}")
        check("asymmetric/high-diff",
              res_as.diff_trim_mean >= 20.0 or res_as.diff_p95 >= 80.0,
              f"不对称图均值 {res_as.diff_trim_mean:.2f}、"
              f"P95 {res_as.diff_p95:.2f}（最大 {res_as.diff_max:.2f}）/255")
        check("asymmetric/verdict-fail", v_as == "fail",
              f"显式判定={v_as}（{why_as}），要求 fail")

    # ---- 4. 近空图：证据不足，不许硬给轴 ----
    blank = np.zeros((200, 200, 4), dtype=np.uint8)
    blank[95:105, 95:105, 3] = 255  # 极小一块内容
    f_blank = fit_axis(blank)
    check("sparse/insufficient", f_blank.verdict == "insufficient",
          f"verdict={f_blank.verdict}, reason={f_blank.reason}")

    print("\n".join(f"导出目录: {outdir}" for _ in [0]))
    print(f"结果：{'全部通过' if ok else '存在失败项'}")
    return ok
