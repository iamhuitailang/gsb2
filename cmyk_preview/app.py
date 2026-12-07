"""tkinter 界面: 四通道查看、超额标注、两种降墨切换、保护区圈选与版图导出。

运行: python3 -m cmyk_preview.app
"""

from __future__ import annotations

import os
import tkinter as tk
from tkinter import filedialog, messagebox, ttk

import numpy as np
from PIL import Image, ImageTk

from . import core, sample, view

SCALE = 2                       # 画布固定放大两倍, 最近邻, 不插值
TEXT_MARGIN = 2                 # 纯黑小字留边半径(像素)
DEFAULT_LIMIT = 300.0
DEFAULT_DROP_WARN = 15.0


class App:
    def __init__(self, root: tk.Tk):
        self.root = root
        root.title("CMYK 四色叠印墨量预览")
        root.resizable(False, False)

        self.sample = sample.build_sample()
        self.original = self.sample.plates.copy()
        self.height, self.width = self.original.shape[1:]

        # 界面状态
        self.view_mode = tk.StringVar(value="composite")
        self.overlay_mode = tk.StringVar(value="exceed")
        self.limit_var = tk.DoubleVar(value=DEFAULT_LIMIT)
        self.method_var = tk.StringVar(value=core.METHOD_PROPORTIONAL)
        self.drop_var = tk.DoubleVar(value=DEFAULT_DROP_WARN)
        self.protected_rects: list[tuple] = []
        self.highlight_rect = None

        # 圈选临时状态
        self._drag_start = None
        self._drag_rect_id = None
        self._photo = None

        self._build_ui()
        self.recompute()

    # ------------------------------------------------------------ 界面搭建

    def _build_ui(self) -> None:
        left = ttk.Frame(self.root, padding=6)
        left.grid(row=0, column=0, sticky="nsew")
        right = ttk.Frame(self.root, padding=6)
        right.grid(row=0, column=1, sticky="ns")

        self.canvas = tk.Canvas(
            left, width=self.width * SCALE, height=self.height * SCALE,
            highlightthickness=1, highlightbackground="#888", background="white",
        )
        self.canvas.grid(row=0, column=0)
        self.canvas.bind("<ButtonPress-1>", self._on_press)
        self.canvas.bind("<B1-Motion>", self._on_drag)
        self.canvas.bind("<ButtonRelease-1>", self._on_release)
        self.canvas.bind("<Motion>", self._on_motion)

        self.status = ttk.Label(left, text="", foreground="#444", justify="left")
        self.status.grid(row=1, column=0, sticky="w", pady=(6, 0))

        # 超额标识色图例: 青=C 品红=M 黄=Y 白=K, 多通道贡献按比例混合
        legend = tk.Canvas(left, height=22, width=self.width * SCALE,
                           highlightthickness=0, background="#f4f4f4")
        legend.grid(row=2, column=0, sticky="ew", pady=(4, 0))
        lx = 8
        legend.create_rectangle(lx, 5, lx + 14, 17, fill="#ff2d2d", outline="#666")
        legend.create_text(lx + 19, 11, text="超额区域", anchor="w", fill="#333")
        lx += 86
        for ch, label in zip(core.CHANNELS,
                             ("C 造成", "M 造成", "Y 造成", "K 造成")):
            color = "#%02x%02x%02x" % view.CHANNEL_COLORS[ch]
            legend.create_rectangle(lx, 5, lx + 14, 17, fill=color, outline="#666")
            legend.create_text(lx + 19, 11, text=label, anchor="w", fill="#333")
            lx += 72
        legend.create_text(lx + 6, 11, anchor="w",
                           text="描边色=造成通道的混合色（四通道全涉及呈白色），悬停像素可查具体通道",
                           fill="#666")

        pad = {"padx": 4, "pady": 3}

        ttk.Label(right, text="通道视图").grid(row=0, column=0, sticky="w", **pad)
        for i, (mode, label) in enumerate(zip(view.VIEW_MODES, view.VIEW_MODE_LABELS)):
            ttk.Radiobutton(right, text=label, value=mode,
                            variable=self.view_mode, command=self.refresh
                            ).grid(row=1 + i, column=0, sticky="w", padx=8)

        row = 6
        ttk.Label(right, text="叠加标注").grid(row=row, column=0, sticky="w", **pad)
        for i, (mode, label) in enumerate(zip(view.OVERLAY_MODES, view.OVERLAY_LABELS)):
            ttk.Radiobutton(right, text=label, value=mode,
                            variable=self.overlay_mode, command=self.refresh
                            ).grid(row=row + 1 + i, column=0, sticky="w", padx=8)

        row = 12
        ttk.Label(right, text="总量上限 (0~400)").grid(row=row, column=0, sticky="w", **pad)
        ttk.Spinbox(right, from_=0, to=400, increment=5, width=8,
                    textvariable=self.limit_var
                    ).grid(row=row + 1, column=0, sticky="w", padx=8)

        ttk.Label(right, text="降墨方式").grid(row=row + 2, column=0, sticky="w", **pad)
        methods = [
            (core.METHOD_NONE, "不处理(只看原图)"),
            (core.METHOD_PROPORTIONAL, "方式一: 四层等比缩减"),
            (core.METHOD_UCR, "方式二: 保黑削彩 + 小字留边"),
        ]
        for i, (mode, label) in enumerate(methods):
            ttk.Radiobutton(right, text=label, value=mode,
                            variable=self.method_var, command=self.recompute
                            ).grid(row=row + 3 + i, column=0, sticky="w", padx=8)

        ttk.Label(right, text="掉墨警示阈值 (百分点)").grid(row=row + 6, column=0,
                                                        sticky="w", **pad)
        ttk.Spinbox(right, from_=1, to=100, increment=1, width=8,
                    textvariable=self.drop_var
                    ).grid(row=row + 7, column=0, sticky="w", padx=8)

        ttk.Separator(right, orient="horizontal").grid(row=row + 8, column=0,
                                                        sticky="ew", pady=6)
        ttk.Label(right, text="不能改的图案: 在左侧图上拖框圈选\n(方式二会自动给纯黑小字留边)",
                  foreground="#666").grid(row=row + 9, column=0, sticky="w", padx=4)
        ttk.Button(right, text="清除全部保护区", command=self.clear_protected
                   ).grid(row=row + 10, column=0, sticky="w", padx=4, pady=4)

        ttk.Separator(right, orient="horizontal").grid(row=row + 11, column=0,
                                                        sticky="ew", pady=6)
        ttk.Button(right, text="导出处理后四张版图 (PNG)", command=self.export_plates
                   ).grid(row=row + 12, column=0, sticky="ew", padx=4, pady=2)
        ttk.Button(right, text="导出锚点处理前后通道值 (CSV)", command=self.export_csv
                   ).grid(row=row + 13, column=0, sticky="ew", padx=4, pady=2)

        ttk.Separator(right, orient="horizontal").grid(row=row + 14, column=0,
                                                        sticky="ew", pady=6)
        ttk.Label(right, text="未解决超额区域 (点击定位)").grid(
            row=row + 15, column=0, sticky="w", **pad)
        self.unresolved_list = tk.Listbox(right, height=8, width=34, exportselection=False)
        self.unresolved_list.grid(row=row + 16, column=0, sticky="ew", padx=4)
        self.unresolved_list.bind("<<ListboxSelect>>", self._on_select_component)
        self.components: list[core.Component] = []

        # 任何参数变化都从原始通道重算
        for var in (self.limit_var, self.method_var, self.drop_var):
            var.trace_add("write", lambda *_: self.recompute())

    # ------------------------------------------------------------ 重算/渲染

    def _build_protected_mask(self) -> np.ndarray:
        mask = core.rects_to_mask(self.protected_rects, self.height, self.width)
        if self.method_var.get() == core.METHOD_UCR:
            # 方式二: 纯黑小字字形连同留边一起保护, 削墨不碰它们
            margin = core.dilate(self.sample.text_mask, TEXT_MARGIN)
            mask |= margin
        return mask

    def recompute(self) -> None:
        try:
            limit = float(self.limit_var.get())
            drop_threshold = float(self.drop_var.get())
        except (tk.TclError, ValueError):
            return
        method = self.method_var.get()
        protected = self._build_protected_mask()

        self.report = core.analyze(
            self.original, limit=limit, method=method,
            protected_mask=protected, drop_threshold=drop_threshold,
        )
        # 未解决列表: 给出原因, 保护区/留边导致的也保留在列表里
        reason_map = np.full((self.height, self.width), "", dtype=object)
        if method == core.METHOD_UCR:
            margin = core.dilate(self.sample.text_mask, TEXT_MARGIN)
            reason_map[margin] = "纯黑小字留边"
        reason_map[core.rects_to_mask(self.protected_rects, self.height, self.width)] = "手动保护区"
        self.components = core.label_components(
            self.report.unresolved_mask, self.report.total_after, reason_map
        )
        self.unresolved_list.delete(0, tk.END)
        for comp in self.components:
            x0, y0, x1, y1 = comp.bbox
            why = f"，原因: {comp.reason}" if comp.reason else ""
            self.unresolved_list.insert(
                tk.END, f"{x0},{y0} 大小{comp.pixel_count}px 峰值{comp.max_total:.0f}{why}"
            )
        if not self.components:
            self.unresolved_list.insert(tk.END, "(无)")
        self.refresh()

    def refresh(self) -> None:
        if not hasattr(self, "report"):
            return
        rgb = view.render_report(
            self.report.plates_out, self.report,
            view_mode=self.view_mode.get(),
            overlay_mode=self.overlay_mode.get(),
            protected_rects=self.protected_rects,
            highlight_rect=self.highlight_rect,
        )
        image = view.to_pil(rgb).resize(
            (self.width * SCALE, self.height * SCALE), Image.Resampling.NEAREST
        )
        self._photo = ImageTk.PhotoImage(image)
        self.canvas.delete("all")
        self.canvas.create_image(0, 0, anchor="nw", image=self._photo)
        if self._drag_rect_id is not None:
            self._drag_rect_id = None
        self._update_status()

    def _update_status(self) -> None:
        r = self.report
        s = r.stats
        limit = r.limit
        per_ch = "  ".join(
            f"{core.CHANNELS[i]}:{int(r.contributions[i].sum())}px"
            for i in range(4)
        )
        text = (
            f"上限 {limit:.0f} | 原图超额 {s['exceed']}px（{per_ch}）| "
            f"已改动 {s['changed']}px | 未解决 {s['unresolved']}px | "
            f"掉墨警示 {s['drop_warn']}px | 保护区 {s['protected']}px\n"
            f"规则: 总量=C+M+Y+K，严格大于上限才算超额（恰好 {limit:.0f} 不算）；"
            f"红底=超额区域，描边色按造成超额的通道混合"
        )
        self.status.config(text=text)

    # ------------------------------------------------------------ 圈选交互

    def _to_image_xy(self, event) -> tuple[int, int]:
        x = min(max(event.x // SCALE, 0), self.width - 1)
        y = min(max(event.y // SCALE, 0), self.height - 1)
        return x, y

    def _on_press(self, event) -> None:
        x, y = self._to_image_xy(event)
        self._drag_start = (x, y)
        self._drag_rect_id = self.canvas.create_rectangle(
            event.x, event.y, event.x, event.y, outline="#ff4040", width=1
        )

    def _on_drag(self, event) -> None:
        if self._drag_rect_id is None or self._drag_start is None:
            return
        x0, y0 = self._drag_start
        self.canvas.coords(
            self._drag_rect_id,
            x0 * SCALE, y0 * SCALE, event.x, event.y,
        )

    def _on_release(self, event) -> None:
        if self._drag_start is None:
            return
        x1, y1 = self._to_image_xy(event)
        x0, y0 = self._drag_start
        self._drag_start = None
        self._drag_rect_id = None
        rect = (min(x0, x1), min(y0, y1), max(x0, x1) + 1, max(y0, y1) + 1)
        if rect[2] - rect[0] >= 2 and rect[3] - rect[1] >= 2:
            self.protected_rects.append(rect)
        self.recompute()

    def clear_protected(self) -> None:
        self.protected_rects.clear()
        self.highlight_rect = None
        self.recompute()

    def _on_select_component(self, _event) -> None:
        sel = self.unresolved_list.curselection()
        if not sel or not self.components:
            return
        comp = self.components[sel[0]]
        self.highlight_rect = comp.bbox
        self.refresh()

    # ------------------------------------------------------------ 像素查看

    def _on_motion(self, event) -> None:
        x, y = self._to_image_xy(event)
        r = self.report
        o = self.original[:, y, x]
        p = r.plates_out[:, y, x]
        over = "超额" if r.exceed_mask[y, x] else "达标"
        causes = [core.CHANNELS[i] for i in range(4) if r.contributions[i, y, x]]
        drops = [f"{core.CHANNELS[i]}-{r.drop[i, y, x]:.1f}"
                 for i in range(4) if r.drop[i, y, x] > core.EPS]
        lines = [
            f"像素 ({x},{y}) {over}" + (f"，造成通道: {'/'.join(causes)}" if causes else ""),
            "原: C{c:.1f} M{m:.1f} Y{y:.1f} K{k:.1f} 总量{t:.1f}".format(
                c=o[0], m=o[1], y=o[2], k=o[3], t=o.sum()),
            "后: C{c:.1f} M{m:.1f} Y{y:.1f} K{k:.1f} 总量{t:.1f}".format(
                c=p[0], m=p[1], y=p[2], k=p[3], t=p.sum()),
        ]
        if drops:
            lines.append("削减: " + " ".join(drops))
        if r.drop_warn_mask[y, x]:
            warn_ch = [core.CHANNELS[i] for i in range(4)
                       if r.drop_warn_channels[i, y, x]]
            lines.append(f"⚠ 通道 {'/'.join(warn_ch)} 掉墨超过阈值 {r.drop_threshold:.0f}，明暗会受影响")
        self.root.title("CMYK 四色叠印墨量预览 — " + " | ".join(lines))

    # ------------------------------------------------------------ 导出

    def export_plates(self) -> None:
        out_dir = filedialog.askdirectory(title="选择版图导出目录")
        if not out_dir:
            return
        paths = core.export_plates(self.report.plates_out, out_dir,
                                   prefix=f"plate_limit{self.report.limit:.0f}")
        messagebox.showinfo("导出完成", "已写入:\n" + "\n".join(os.path.basename(p) for p in paths))

    def export_csv(self) -> None:
        path = filedialog.asksaveasfilename(
            title="导出锚点通道值", defaultextension=".csv",
            initialfile="anchor_values.csv",
            filetypes=[("CSV", "*.csv")],
        )
        if not path:
            return
        core.export_anchor_csv(path, self.sample.anchors, self.original,
                               self.report.plates_out, self.report.limit)
        messagebox.showinfo("导出完成", f"已写入: {path}")


def main() -> None:
    root = tk.Tk()
    App(root)
    root.mainloop()


if __name__ == "__main__":
    main()
