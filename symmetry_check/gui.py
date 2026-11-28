"""matplotlib 交互界面（需求 1、3、5）。

四个视图：原图+轴线 / 对折叠加 / 差异图 / 轴候选分数面；
滑块手工微调角度与偏移，按钮在候选间切换，点击图中任意点查看
镜像落点、两侧读数和无法比较的原因。
"""

from __future__ import annotations

import json
import numpy as np
import matplotlib

# 优先 TkAgg（滑块/按钮体验最好），不可用时退回系统自带的交互后端；
# 无界面环境（MPLBACKEND=Agg）下也能被测试代码直接构造。
if not matplotlib.get_backend().lower().startswith("agg"):
    try:
        matplotlib.use("TkAgg")
    except ImportError:
        pass
import matplotlib.pyplot as plt
from matplotlib.widgets import Slider, Button
from matplotlib import font_manager
from mpl_toolkits.axes_grid1 import make_axes_locatable

from .axisfit import fit_axis
from .compare import compare
from .export import overlay_image, difference_image, fold_panels
from .imaging import image_center, load_rgba


def _setup_cjk_font() -> str:
    """尽量选一个系统里存在的中文字体，找不到就退回英文标签。"""
    candidates = ["PingFang SC", "Hiragino Sans GB", "Heiti SC",
                  "Songti SC", "STHeiti", "Arial Unicode MS"]
    installed = {f.name for f in font_manager.fontManager.ttflist}
    for name in candidates:
        if name in installed:
            plt.rcParams["font.sans-serif"] = [name, "DejaVu Sans"]
            plt.rcParams["axes.unicode_minus"] = False
            return name
    return ""


class SymmetryGUI:
    def __init__(self, img: np.ndarray, title: str = "对称轴核对"):
        self.img = img
        self.center = image_center(img)
        h, w = img.shape[:2]
        self.long_side = max(h, w)
        self.font_ok = bool(_setup_cjk_font())
        L = (lambda zh, en: zh if self.font_ok else en)
        self.L = L

        fit = fit_axis(img)
        self.fit = fit
        if fit.best is not None:
            theta0 = fit.best.axis.theta_deg
            off0 = fit.best.axis.offset
        else:
            theta0, off0 = 0.0, 0.0
        self.theta = theta0
        self.offset = off0
        self.points: list[dict] = []
        self._markers: list = []

        self.fig, axes = plt.subplots(2, 2, figsize=(13, 10))
        self.ax_orig, self.ax_ov, self.ax_diff, self.ax_score = axes.ravel()
        self.fig.suptitle(title, fontsize=14)
        plt.subplots_adjust(left=0.06, right=0.97, top=0.93,
                            bottom=0.20, hspace=0.28, wspace=0.12)

        self._build_controls(L)
        self._build_score_panel(L)
        self.refresh()
        self.cid = self.fig.canvas.mpl_connect(
            "button_press_event", self.on_click)

    # ---------------- 控件 ----------------
    def _build_controls(self, L):
        ax_th = plt.axes([0.08, 0.115, 0.70, 0.03])
        ax_off = plt.axes([0.08, 0.065, 0.70, 0.03])
        self.sl_th = Slider(ax_th, L("倾角 θ(°)", "theta (deg)"),
                            -30, 30, valinit=self.theta, valstep=0.1)
        self.sl_off = Slider(
            ax_off, L("法向偏移(px)", "offset (px)"),
            -0.3 * self.long_side, 0.3 * self.long_side,
            valinit=self.offset, valstep=0.5)
        self.sl_th.on_changed(self._on_slider)
        self.sl_off.on_changed(self._on_slider)

        specs = [
            (L("重新估计", "refit"), self.refit, 0.80),
            (L("候选 1", "cand 1"), lambda e: self.jump(0), 0.80),
            (L("候选 2", "cand 2"), lambda e: self.jump(1), 0.88),
            (L("候选 3", "cand 3"), lambda e: self.jump(2), 0.96),
            (L("导出", "export"), self.export, 0.80),
            (L("清点", "clear pts"), self.clear_points, 0.88),
        ]
        self.buttons = []
        for label, cb, right in specs:
            ax_b = plt.axes([right, 0.008, 0.075, 0.035])
            b = Button(ax_b, label)
            b.on_clicked(cb)
            self.buttons.append(b)

    def _build_score_panel(self, L):
        self.ax_score.clear()
        f = self.fit
        if f.score_surface.size and np.isfinite(f.score_surface).any():
            self.ax_score.set_axis_on()
            im = self.ax_score.imshow(
                f.score_surface, aspect="auto", origin="lower",
                extent=[f.offset_grid[0], f.offset_grid[-1],
                        f.theta_grid[0], f.theta_grid[-1]],
                cmap="viridis")
            self.ax_score.set_title(L("候选分数面（越暗越好，×为当前轴）",
                                      "score surface (darker better)"))
            self.ax_score.set_xlabel(L("偏移(缩小图像素)", "offset"))
            self.ax_score.set_ylabel(L("倾角(°)", "theta"))
            self._score_im = im
            self._score_cross, = self.ax_score.plot(
                [], [], "rx", markersize=10, mew=2)
            self._update_score_cross()
            # 用独立可重建的轴放 colorbar，避免重复 remove 触发 mpl 内部 bug
            divider = make_axes_locatable(self.ax_score)
            cax = divider.append_axes("right", size="5%", pad=0.08)
            self._score_cbar = plt.colorbar(im, cax=cax)
        else:
            self.ax_score.text(0.5, 0.5,
                               L("无有效候选分数", "no valid score"),
                               ha="center", va="center")
            self.ax_score.set_axis_off()
            self._score_im = None
            self._score_cross = None
            self._score_cbar = None

    def _update_score_cross(self):
        if self._score_im is None or self._score_cross is None:
            return
        # 分数面的偏移轴是缩小图坐标，当前 offset 按搜索比例换算
        f = self.fit
        off_small = self.offset * f.search_scale
        self._score_cross.set_data([off_small], [self.theta])

    # ---------------- 刷新 ----------------
    def _on_slider(self, _=None):
        self.theta = float(self.sl_th.val)
        self.offset = float(self.sl_off.val)
        self.refresh()

    def jump(self, idx: int):
        cands = self.fit.candidates
        if idx >= len(cands):
            return
        ax = cands[idx].axis
        self.set_axis(ax.theta_deg, ax.offset)

    def set_axis(self, theta: float, offset: float):
        self.theta, self.offset = theta, offset
        self.sl_th.set_val(theta)
        self.sl_off.set_val(offset)
        self.refresh()

    def refit(self, _=None):
        self.fit = fit_axis(self.img)
        self._build_score_panel(self.L)
        if self.fit.best is not None:
            self.set_axis(self.fit.best.axis.theta_deg,
                          self.fit.best.axis.offset)
        else:
            self.refresh()

    def current_result(self):
        from .geometry import Axis
        return compare(self.img, Axis(self.theta, self.offset),
                       center=self.center)

    def refresh(self):
        L = self.L
        res = self.current_result()
        for ax in (self.ax_orig, self.ax_ov, self.ax_diff):
            ax.clear()
        from .export import composite_over, draw_axis_line
        self.ax_orig.imshow(draw_axis_line(
            composite_over(self.img), res.axis, self.center))
        self.ax_orig.set_title(L("原图 + 轴线（点击任意点核查）",
                                 "image + axis (click to inspect)"))
        self.ax_ov.imshow(overlay_image(self.img, res.axis, self.center))
        self.ax_ov.set_title(L("对折叠加（半透明镜像）", "fold overlay"))
        self.ax_diff.imshow(difference_image(res, self.center))
        self.ax_diff.set_title(
            L("差异图 蓝=真缺块 暗青=镜像脚印 橙=贴边截断 绿→红=色差",
              "diff: blue=gap teal=footprint orange=clip green->red=color"))

        verdict = {"ok": L("稳定", "stable"),
                   "unstable": L("不稳：请看候选", "unstable: see candidates"),
                   "insufficient": L("证据不足", "insufficient")}
        sym_v, sym_why = res.symmetry_verdict()
        info = (f"{res.axis.describe()}\n"
                f"{L('平均色差', 'trim diff')}: {res.diff_trim_mean:.2f}/255   "
                f"P95: {res.diff_p95:.1f}   "
                f"{L('覆盖', 'coverage')}: {res.coverage:.1%}\n"
                f"{L('单边块', 'one-side blobs')}: {len(res.missing)}   "
                f"{L('估计状态', 'fit')}: {verdict.get(self.fit.verdict, self.fit.verdict)}\n"
                f"{L('对称判定', 'verdict')}: {sym_v.upper()} — {sym_why}")
        self.ax_orig.set_xlabel(info, fontsize=9, loc="left")
        for ax in (self.ax_orig, self.ax_ov, self.ax_diff):
            ax.set_xticks([])
            ax.set_yticks([])
        self._redraw_points(res)
        self._update_score_cross()
        self.fig.canvas.draw_idle()

    # ---------------- 点击核查 ----------------
    def on_click(self, event):
        if event.inaxes not in (self.ax_orig, self.ax_ov, self.ax_diff):
            return
        if event.xdata is None:
            return
        res = self.current_result()
        info = res.point_status(event.xdata, event.ydata, self.center)
        self.points.append(info)
        self._redraw_points(res)
        self.fig.canvas.draw_idle()

    def _redraw_points(self, res):
        for m in self._markers:
            try:
                m.remove()
            except (ValueError, NotImplementedError):
                pass
        self._markers = []
        for p in self.points[-6:]:
            x, y = p["point"]
            rx, ry = p["mirrored_point"]
            self._markers.append(
                self.ax_orig.plot(x, y, "o", ms=9, mfc="none",
                                  mec="yellow", mew=1.6)[0])
            if p["mirrored_in_frame"]:
                self._markers.append(
                    self.ax_orig.plot(rx, ry, "x", ms=9,
                                      color="yellow", mew=1.6)[0])
                self._markers.append(
                    self.ax_orig.plot([x, rx], [y, ry], "-",
                                      color="yellow", lw=0.8, alpha=0.7)[0])
        self._render_point_table()

    def _render_point_table(self):
        L = self.L
        lines = [L("点击点读数（最多保留 6 个）", "inspected points")]
        for p in self.points[-6:]:
            x, y = p["point"]
            rx, ry = p["mirrored_point"]
            if p.get("comparable"):
                lines.append(
                    f"({x:.0f},{y:.0f})->({rx:.0f},{ry:.0f}) "
                    f"{L('色差', 'diff')}={p['color_diff']:.1f}")
            else:
                lines.append(
                    f"({x:.0f},{y:.0f})->({rx:.0f},{ry:.0f}) "
                    f"{L('不可比', 'N/A')}: {p['reason']}")
        self.ax_diff.set_ylabel("\n".join(lines), fontsize=8, loc="top")

    def clear_points(self, _=None):
        self.points.clear()
        self.refresh()

    # ---------------- 导出 ----------------
    def export(self, _=None):
        L = self.L
        res = self.current_result()
        prefix = "symmetry_export"
        paths = {
            "overlay": f"{prefix}_overlay.png",
            "difference": f"{prefix}_difference.png",
            "fold": f"{prefix}_fold.png",
            "metrics": f"{prefix}_metrics.json",
        }
        from PIL import Image
        Image.fromarray(overlay_image(
            self.img, res.axis, self.center)).save(paths["overlay"])
        Image.fromarray(difference_image(
            res, self.center)).save(paths["difference"])
        Image.fromarray(fold_panels(
            self.img, res.axis, self.center)).save(paths["fold"])
        with open(paths["metrics"], "w", encoding="utf-8") as f:
            json.dump({"fit_verdict": self.fit.verdict,
                       "fit_reason": self.fit.reason,
                       "candidates": [c.as_dict() for c in self.fit.candidates],
                       "current": res.metrics()}, f,
                      ensure_ascii=False, indent=2)
        print(L("已导出:", "exported:"), paths)

    def show(self):
        plt.show()


def main(path: str) -> None:
    img = load_rgba(path)
    gui = SymmetryGUI(img, title=f"对称轴核对 — {path}")
    print(gui.fit.reason)
    gui.show()
