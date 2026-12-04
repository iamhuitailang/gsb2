"""lineclean 本机图形界面（Tkinter + Pillow + numpy，无额外 GUI 依赖）。

布局
----
顶部工具栏：打开自带合成图 / 导入图片 / 工具切换（探针、加纸白、加纯墨、
保留画笔、擦除矩形、擦除画笔）。
左画布：彩扫原图，叠加上参考点、保留（绿）/擦除（红）选区、交叠（品红）。
右画布：透明底预览，可在棋盘格 / 自选纯色底板间切换，可叠加可疑标记。
右侧 Notebook：参考点、选区规则（含交叠策略）、调参与底板、导出与读数。
底部状态栏：鼠标所在像素的原始 RGB / 估计 α / 最终 α / 导出 RGBA / 标记。

启动即载入内置合成图并预置好参考与规则，打开就能看到并排对照效果。
"""

from __future__ import annotations

import tkinter as tk
from pathlib import Path
from tkinter import colorchooser, filedialog, messagebox, ttk

import numpy as np
from PIL import Image, ImageDraw, ImageTk

from .compose import (BASE_SWATCHES, DEFAULT_BASE, build_preview,
                       load_font, side_by_side)
from .core import (CleanParams, POLICY_LABELS, Ref, Rule,
                   refs_from_suggestion, suggest_references)
from .export import export_transparent_png, write_metadata
from .pipeline import process_workspace, run_fixed_samples, workspace_meta
from .synthetic import Workspace, build_demo_workspace, save_png

BG = "#26262b"
PANEL_BG = "#f4f4f6"
KEEP_COLOR = (46, 204, 113)
ERASE_COLOR = (231, 76, 60)
OVERLAP_COLOR = (255, 0, 255)
PAPER_REF_COLOR = (0, 110, 255)
INK_REF_COLOR = (255, 210, 0)


def _hex(rgb: tuple[int, int, int]) -> str:
    return "#%02x%02x%02x" % tuple(int(v) for v in rgb)


def _blend(view: np.ndarray, color: tuple[int, int, int],
           mask_alpha: np.ndarray) -> np.ndarray:
    m = mask_alpha[..., None]
    col = np.asarray(color, np.float32)
    out = view.astype(np.float32) * (1.0 - m) + col * m
    return np.clip(np.round(out), 0, 255).astype(np.uint8)


class ScrollFrame(ttk.Frame):
    """带垂直滚动条的面板；鼠标滚轮按指针所在位置路由到对应实例。"""

    def __init__(self, master):
        super().__init__(master)
        self.canvas = tk.Canvas(self, borderwidth=0, highlightthickness=0,
                                background=PANEL_BG)
        self.bar = ttk.Scrollbar(self, orient="vertical", command=self.canvas.yview)
        self.inner = ttk.Frame(self.canvas)
        self._win = self.canvas.create_window((0, 0), window=self.inner, anchor="nw")
        self.canvas.configure(yscrollcommand=self.bar.set)
        self.canvas.pack(side="left", fill="both", expand=True)
        self.bar.pack(side="right", fill="y")
        self.inner.bind("<Configure>", lambda _e: self.canvas.configure(
            scrollregion=self.canvas.bbox("all")))
        self.canvas.bind("<Configure>", self._on_configure)
        self.canvas.bind_all("<MouseWheel>", self._on_wheel)
        self.canvas.bind_all("<Button-4>", lambda e: self._wheel_button(e, -1))
        self.canvas.bind_all("<Button-5>", lambda e: self._wheel_button(e, 1))

    def _on_configure(self, event):
        self.canvas.itemconfigure(self._win, width=event.width)

    def _pointer_inside(self, event) -> bool:
        w = self.canvas.winfo_containing(event.x_root, event.y_root)
        node = w
        while node is not None:
            if node is self.canvas:
                return True
            node = node.master
        return False

    def _on_wheel(self, event):
        if self._pointer_inside(event):
            self._scroll(int(-event.delta / 3))

    def _wheel_button(self, event, steps: int):
        if self._pointer_inside(event):
            self._scroll(steps)

    def _scroll(self, steps: int):
        self.canvas.yview_scroll(steps, "units")


class LineCleanApp(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title("lineclean — 扫描线稿软抠图 / 去灰边本机工具")
        self.geometry("1480x920")
        self.minsize(1240, 760)
        self.configure(background=BG)

        # ---- 状态 ----
        self.ws: Workspace | None = None
        self.bundle = None
        self._left_photo = None
        self._right_photo = None
        self.left_view: dict | None = None
        self.right_view: dict | None = None
        self._left_full: np.ndarray | None = None
        self._right_full: np.ndarray | None = None
        self._drag: dict | None = None
        self._recomp_job: str | None = None
        self._render_job: str | None = None
        self._new_ref_n = 0
        self._new_rule_n = 0
        self.base_rgb: tuple[int, int, int] = DEFAULT_BASE

        # ---- 控件变量 ----
        self.tool = tk.StringVar(value="probe")
        self.preview_mode = tk.StringVar(value="checker")
        self.show_markers = tk.BooleanVar(value=True)
        self.policy = tk.StringVar(value="keep_wins")
        self.brush_width = tk.IntVar(value=10)
        self.var_gamma = tk.DoubleVar(value=1.0)
        self.var_knee = tk.DoubleVar(value=0.05)
        self.var_chroma = tk.DoubleVar(value=26.0)
        self.var_keep = tk.DoubleVar(value=0.7)
        self.var_color_protect = tk.BooleanVar(value=True)
        self.probe_var = tk.StringVar(value="像素读数：把鼠标移到左图（彩扫）或右图（预览）上")
        self.overlap_var = tk.StringVar(value="尚无选区")
        self.message_var = tk.StringVar(value="就绪")
        self.export_info = tk.StringVar(value="导出的透明 PNG 会在同目录写 .meta.json，记录原图尺寸与全部规则")

        self._build_menu()
        self._build_toolbar()
        self._build_main()
        self._build_statusbar()

        # 打开即载入自带合成图（含预置参考与交叠规则）
        self.after(60, self._load_demo)
        self.protocol("WM_DELETE_WINDOW", self.destroy)

    # ------------------------------------------------------------------ UI
    def _build_menu(self):
        menubar = tk.Menu(self)
        m_file = tk.Menu(menubar, tearoff=0)
        m_file.add_command(label="打开自带合成图…", command=self._load_demo)
        m_file.add_command(label="导入普通图片…", command=self._import_image)
        m_file.add_separator()
        m_file.add_command(label="导出当前透明 PNG…", command=self._export_png)
        m_file.add_command(label="导出并排对照 PNG…", command=self._export_comparison)
        m_file.add_separator()
        m_file.add_command(label="退出", command=self.destroy)
        menubar.add_cascade(label="文件", menu=m_file)
        m_tools = tk.Menu(menubar, tearoff=0)
        m_tools.add_command(label="自动建议参考点", command=self._auto_refs)
        m_tools.add_command(label="生成固定小样与像素读数…", command=self._generate_samples)
        menubar.add_cascade(label="工具", menu=m_tools)
        self.config(menu=menubar)

    def _build_toolbar(self):
        bar = tk.Frame(self, bg="#33333a", height=52)
        bar.pack(side="top", fill="x")
        bar.pack_propagate(False)

        def btn(text, cmd):
            b = ttk.Button(bar, text=text, command=cmd)
            b.pack(side="left", padx=(8 if text.startswith(("打开", "导入")) else 4, 0), pady=10)
            return b

        btn("打开自带合成图", self._load_demo)
        btn("导入图片…", self._import_image)
        ttk.Separator(bar, orient="vertical").pack(side="left", fill="y", padx=10, pady=8)

        tools = [
            ("probe", "探针"),
            ("paper", "加纸白参考"),
            ("ink", "加纯墨参考"),
            ("keep", "保留淡线"),
            ("erase_rect", "擦除矩形"),
            ("erase_brush", "擦除画笔"),
        ]
        for value, text in tools:
            rb = tk.Radiobutton(
                bar, text=text, value=value, variable=self.tool,
                indicatoron=0, bg="#33333a", fg="#e6e6ec",
                selectcolor="#5b6b8c", activebackground="#45454f",
                activeforeground="white", font=("PingFang SC", 12),
                borderwidth=1, relief="flat", padx=8, pady=4,
                command=self._on_tool_change)
            rb.pack(side="left", padx=3, pady=9)

        ttk.Separator(bar, orient="vertical").pack(side="left", fill="y", padx=10, pady=8)
        btn("自动参考", self._auto_refs)
        btn("导出透明图", self._export_png)

        self.tool_hint = tk.Label(bar, text="当前：探针（移动鼠标读像素）",
                                  bg="#33333a", fg="#cfcfd6", font=("PingFang SC", 12))
        self.tool_hint.pack(side="right", padx=12)

    def _build_main(self):
        paned = ttk.PanedWindow(self, orient="horizontal")
        paned.pack(side="top", fill="both", expand=True, padx=8, pady=(6, 4))

        left_box = tk.Frame(paned, bg=BG)
        right_box = tk.Frame(paned, bg=BG)
        panel = ttk.Frame(paned, width=360)
        paned.add(left_box, weight=3)
        paned.add(right_box, weight=3)
        paned.add(panel, weight=2)

        tk.Label(left_box, text="彩扫原图（参考点 + 选区叠加）", bg=BG, fg="#e8e8ee",
                 font=("PingFang SC", 13, "bold")).pack(anchor="w", pady=(2, 2))
        self.canvas_left = tk.Canvas(left_box, bg="#1c1c20", highlightthickness=0)
        self.canvas_left.pack(fill="both", expand=True)

        tk.Label(right_box, text="透明底预览（软边 alpha 合成）", bg=BG, fg="#e8e8ee",
                 font=("PingFang SC", 13, "bold")).pack(anchor="w", pady=(2, 2))
        self.canvas_right = tk.Canvas(right_box, bg="#1c1c20", highlightthickness=0)
        self.canvas_right.pack(fill="both", expand=True)

        self._bind_canvas_events()
        self._build_panel(panel)

        self.canvas_left.bind("<Configure>", lambda _e: self._schedule_render())
        self.canvas_right.bind("<Configure>", lambda _e: self._schedule_render())

    def _bind_canvas_events(self):
        cl, cr = self.canvas_left, self.canvas_right
        cl.bind("<ButtonPress-1>", self._on_press)
        cl.bind("<B1-Motion>", self._on_drag)
        cl.bind("<ButtonRelease-1>", self._on_release)
        cl.bind("<Motion>", lambda e: self._on_hover(e, "left"))
        cl.bind("<Leave>", lambda _e: self.probe_var.set(
            "像素读数：把鼠标移到左图（彩扫）或右图（预览）上"))
        cr.bind("<Motion>", lambda e: self._on_hover(e, "right"))

    def _build_panel(self, panel: ttk.Frame):
        notebook = ttk.Notebook(panel)
        notebook.pack(fill="both", expand=True)
        tab_refs = ttk.Frame(notebook)
        tab_rules = ttk.Frame(notebook)
        tab_tune = ttk.Frame(notebook)
        tab_export = ttk.Frame(notebook)
        notebook.add(tab_refs, text="① 参考点")
        notebook.add(tab_rules, text="② 选区规则")
        notebook.add(tab_tune, text="③ 调参 / 底板")
        notebook.add(tab_export, text="④ 导出 / 读数")
        self.notebook = notebook

        self._build_refs_tab(tab_refs)
        self._build_rules_tab(tab_rules)
        self._build_tune_tab(tab_tune)
        self._build_export_tab(tab_export)

    # ---- 参考点 tab -------------------------------------------------------
    def _build_refs_tab(self, tab):
        hint = tk.Label(tab, wraplength=330, justify="left",
                        text="① 在顶部选「加纸白参考」或「加纯墨参考」，然后在左图对应位置点击；"
                             "纸白取邻域中位色，纯墨自动吸附邻域最暗的墨芯。\n"
                             "② 每行前面的勾选框可逐个关掉参考，结果立即重算，方便对比哪些像素靠哪块参考。",
                        fg="#444", bg=PANEL_BG, font=("PingFang SC", 11))
        hint.pack(fill="x", padx=10, pady=(10, 6))
        row = ttk.Frame(tab)
        row.pack(fill="x", padx=8)
        ttk.Button(row, text="自动建议 4+4", command=self._auto_refs).pack(side="left", padx=2)
        ttk.Button(row, text="清空参考", command=self._clear_refs).pack(side="left", padx=2)
        self.refs_scroll = ScrollFrame(tab)
        self.refs_scroll.pack(fill="both", expand=True, padx=6, pady=6)
        self.refs_inner = self.refs_scroll.inner

    def refresh_refs_panel(self):
        for child in self.refs_inner.winfo_children():
            child.destroy()
        if self.ws is None:
            return
        for ref in self.ws.refs:
            row = tk.Frame(self.refs_inner, bg=PANEL_BG)
            row.pack(fill="x", padx=4, pady=2)
            var = tk.BooleanVar(value=ref.enabled)
            cb = tk.Checkbutton(row, variable=var, bg=PANEL_BG,
                                command=lambda r=ref, v=var: self._toggle_ref(r, v.get()))
            cb.pack(side="left")
            sw = tk.Label(row, width=2, height=1, bg=_hex(ref.color),
                          relief="solid", borderwidth=1)
            sw.pack(side="left", padx=(2, 6))
            kind_text = "纸白" if ref.kind == "paper" else "纯墨"
            kind_color = PAPER_REF_COLOR if ref.kind == "paper" else (180, 140, 0)
            tk.Label(row, text=f"[{kind_text}] {ref.name or ref.id}  ({ref.x},{ref.y})",
                     bg=PANEL_BG, fg=_hex(kind_color), font=("PingFang SC", 11),
                     anchor="w").pack(side="left", fill="x", expand=True)
            ttk.Button(row, text="删", width=3,
                       command=lambda r=ref: self._delete_ref(r)).pack(side="right")

    def _toggle_ref(self, ref: Ref, enabled: bool):
        ref.enabled = bool(enabled)
        self.schedule_recompute()

    def _delete_ref(self, ref: Ref):
        if self.ws:
            self.ws.refs = [r for r in self.ws.refs if r.id != ref.id]
        self.refresh_refs_panel()
        self.schedule_recompute()

    def _clear_refs(self):
        if self.ws:
            self.ws.refs = []
        self.refresh_refs_panel()
        self.schedule_recompute()

    def _auto_refs(self):
        if self.ws is None:
            return
        suggestions = suggest_references(self.ws.rgb)
        self.ws.refs = refs_from_suggestion(self.ws.rgb, suggestions)
        self.refresh_refs_panel()
        self.schedule_recompute()
        self.message_var.set("已按网格最亮/最暗像素自动放置参考点，可逐个勾选调整")

    # ---- 选区 tab ---------------------------------------------------------
    def _build_rules_tab(self, tab):
        pol = ttk.LabelFrame(tab, text="两个选区交叠时的当前规则")
        pol.pack(fill="x", padx=10, pady=(10, 6))
        for value, text in [("keep_wins", "保留优先（推荐：淡线不被擦除区吃掉）"),
                             ("erase_wins", "擦除优先（交叠处一律擦成透明）"),
                             ("last_wins", "后画优先（按创建顺序，后画的生效）")]:
            ttk.Radiobutton(pol, text=text, value=value, variable=self.policy,
                            command=self._on_policy_change).pack(anchor="w", padx=10, pady=2)
        self.policy_hint = tk.Label(pol, text=POLICY_LABELS["keep_wins"], wraplength=330,
                                    justify="left", fg="#555", bg="#f0f0f3",
                                    font=("PingFang SC", 10))
        self.policy_hint.pack(fill="x", padx=8, pady=(2, 8))
        tk.Label(tab, textvariable=self.overlap_var, wraplength=330, justify="left",
                 fg="#b0008a", bg=PANEL_BG, font=("PingFang SC", 11, "bold")
                 ).pack(fill="x", padx=12)

        brush = ttk.LabelFrame(tab, text="画笔宽度 / 保留强度")
        brush.pack(fill="x", padx=10, pady=8)
        ttk.Label(brush, text="画笔宽度(px)").pack(anchor="w", padx=10, pady=(8, 0))
        ttk.Scale(brush, from_=3, to=44, variable=self.brush_width,
                  command=lambda v: self.brush_width_lab.configure(text=f"{float(v):.0f}")).pack(
            fill="x", padx=10)
        self.brush_width_lab = ttk.Label(brush, text="10")
        self.brush_width_lab.pack(anchor="e", padx=10)
        ttk.Label(brush, text="保留强度（保留选区中心把 α 托到的下限）").pack(anchor="w", padx=10)
        ttk.Scale(brush, from_=0.3, to=1.0, variable=self.var_keep,
                  command=lambda _v: self._on_param_change()).pack(fill="x", padx=10)

        btns = ttk.Frame(tab)
        btns.pack(fill="x", padx=10)
        ttk.Button(btns, text="清空全部选区", command=self._clear_rules).pack(side="left", padx=2)

        self.rules_scroll = ScrollFrame(tab)
        self.rules_scroll.pack(fill="both", expand=True, padx=6, pady=6)
        self.rules_inner = self.rules_scroll.inner

    def refresh_rules_panel(self):
        for child in self.rules_inner.winfo_children():
            child.destroy()
        if self.ws is None:
            return
        for rule in self.ws.rules:
            row = tk.Frame(self.rules_inner, bg=PANEL_BG)
            row.pack(fill="x", padx=4, pady=2)
            var = tk.BooleanVar(value=rule.enabled)
            tk.Checkbutton(row, variable=var, bg=PANEL_BG,
                           command=lambda r=rule, v=var: self._toggle_rule(r, v.get())
                           ).pack(side="left")
            if rule.kind == "keep":
                tag = tk.Label(row, text="保留", bg=_hex(KEEP_COLOR), fg="white",
                               font=("PingFang SC", 10, "bold"), padx=4)
            else:
                tag = tk.Label(row, text="擦除", bg=_hex(ERASE_COLOR), fg="white",
                               font=("PingFang SC", 10, "bold"), padx=4)
            tag.pack(side="left", padx=(2, 6))
            summary = self._rule_summary(rule)
            tk.Label(row, text=f"{rule.name or rule.id}  {summary}", bg=PANEL_BG,
                     fg="#333", font=("PingFang SC", 10), anchor="w", wraplength=210,
                     justify="left").pack(side="left", fill="x", expand=True)
            ttk.Button(row, text="删", width=3,
                       command=lambda r=rule: self._delete_rule(r)).pack(side="right")

    @staticmethod
    def _rule_summary(rule: Rule) -> str:
        sh = rule.shape
        if sh.get("type") == "rect":
            x0, y0, x1, y1 = sh["rect"]
            return f"矩形 {x1-x0:.0f}×{y1-y0:.0f}"
        pts = sh.get("points", [])
        return f"线段 {len(pts)} 点 / 宽 {sh.get('width', 8):.0f}"

    def _toggle_rule(self, rule: Rule, enabled: bool):
        rule.enabled = bool(enabled)
        self.schedule_recompute()

    def _delete_rule(self, rule: Rule):
        if self.ws:
            self.ws.rules = [r for r in self.ws.rules if r.id != rule.id]
        self.refresh_rules_panel()
        self.schedule_recompute()

    def _clear_rules(self):
        if self.ws:
            self.ws.rules = []
        self.refresh_rules_panel()
        self.schedule_recompute()

    def _on_policy_change(self):
        self.policy_hint.configure(text=POLICY_LABELS.get(self.policy.get(), ""))
        self.schedule_recompute()

    # ---- 调参 tab ---------------------------------------------------------
    def _build_tune_tab(self, tab):
        box = ttk.LabelFrame(tab, text="软边曲线 / 浅底抑制")
        box.pack(fill="x", padx=10, pady=(10, 6))

        def slider(parent, label, var, from_, to, fmt, cmd=None):
            ttk.Label(parent, text=label).pack(anchor="w", padx=10, pady=(8, 0))
            lab = ttk.Label(parent, text=fmt(var.get()))
            lab.pack(anchor="e", padx=10)

            def on(v):
                lab.configure(text=fmt(float(v)))
                if cmd:
                    cmd()

            ttk.Scale(parent, from_=from_, to=to, variable=var, command=on).pack(
                fill="x", padx=10)

        slider(box, "软曲线 γ（>1 更干脆，<1 更留淡）", self.var_gamma, 0.5, 2.0,
               lambda v: f"γ = {v:.2f}", self._on_param_change)
        slider(box, "浅底抑制门槛 knee（压住纸纹/灰圈的低 α）", self.var_knee, 0.0, 0.25,
               lambda v: f"knee = {v:.2f}", self._on_param_change)
        slider(box, "彩色保护色度阈值（越低越保护淡彩）", self.var_chroma, 15, 80,
               lambda v: f"chroma > {v:.0f}", self._on_param_change)

        ttk.Checkbutton(box, text="保护高饱和彩色标注（红/蓝批注不被吃掉）",
                        variable=self.var_color_protect,
                        command=self._on_param_change).pack(anchor="w", padx=10, pady=8)

        prev = ttk.LabelFrame(tab, text="另一个纯色底板合成预览")
        prev.pack(fill="x", padx=10, pady=6)
        ttk.Radiobutton(prev, text="棋盘格（透明底）", value="checker",
                        variable=self.preview_mode,
                        command=self._schedule_render).pack(anchor="w", padx=10, pady=(8, 2))
        ttk.Radiobutton(prev, text="纯色底板", value="base", variable=self.preview_mode,
                        command=self._schedule_render).pack(anchor="w", padx=10)
        sw_row = ttk.Frame(prev)
        sw_row.pack(fill="x", padx=10, pady=6)
        for name, rgb in BASE_SWATCHES:
            b = tk.Button(sw_row, text="", width=3, height=1, bg=_hex(rgb),
                          relief="solid", borderwidth=1,
                          command=lambda c=rgb, n=name: self._pick_base(c, n))
            b.pack(side="left", padx=2)
        ttk.Button(sw_row, text="自定义…", command=self._custom_base).pack(side="left", padx=6)
        self.base_lab = ttk.Label(prev, text=f"当前底板：{_hex(DEFAULT_BASE)} 蓝灰")
        self.base_lab.pack(anchor="w", padx=10, pady=(0, 8))

        ttk.Checkbutton(tab, text="在预览上标出疑似双重扣边 / 存疑像素",
                        variable=self.show_markers,
                        command=self._schedule_render).pack(anchor="w", padx=14, pady=6)
        ttk.Button(tab, text="立即重新计算", command=self.recompute).pack(
            anchor="w", padx=14, pady=4)

        note = tk.Label(tab, wraplength=330, justify="left", fg="#666", bg=PANEL_BG,
                        text="提示：橙色=紧贴墨核外侧的浅灰残留圈（疑似双重扣边）；"
                             "品红=关掉参考后结果跳动或颜色偏离纸墨混合轴的存疑像素。"
                             "标记只提示，不自动删改；用擦除/保留选区决定去留。")
        note.pack(fill="x", padx=12, pady=8)

    def _pick_base(self, rgb, name):
        self.base_rgb = rgb
        self.preview_mode.set("base")
        self.base_lab.configure(text=f"当前底板：{_hex(rgb)} {name}")
        self._schedule_render()

    def _custom_base(self):
        color = colorchooser.askcolor(color=_hex(self.base_rgb), title="选择纯色底板")
        if color and color[0]:
            rgb = tuple(int(round(v)) for v in color[0])  # type: ignore[assignment]
            self._pick_base(rgb, "自定义")

    # ---- 导出 tab ---------------------------------------------------------
    def _build_export_tab(self, tab):
        tk.Label(tab, wraplength=330, justify="left", bg=PANEL_BG, fg="#333",
                 text="导出内容均为原图尺寸：透明 PNG 带真实 alpha 通道（软边，非二值）；"
                      "同名 .meta.json 记录源图尺寸、参考、规则、策略与统计。").pack(
            fill="x", padx=12, pady=(12, 8))
        ttk.Button(tab, text="导出当前透明 PNG + 尺寸元数据",
                  command=self._export_png).pack(fill="x", padx=12, pady=4)
        ttk.Button(tab, text="导出左右并排对照 PNG",
                  command=self._export_comparison).pack(fill="x", padx=12, pady=4)
        ttk.Button(tab, text="生成白衬/彩衬/细线小样 + 逐像素读数 CSV",
                  command=self._generate_samples).pack(fill="x", padx=12, pady=4)
        ttk.Separator(tab).pack(fill="x", padx=12, pady=10)
        tk.Label(tab, textvariable=self.export_info, wraplength=330, justify="left",
                 bg=PANEL_BG, fg="#0a6b2e", font=("PingFang SC", 11)).pack(
            fill="x", padx=12)

    def _build_statusbar(self):
        bar = tk.Frame(self, bg="#1c1c20", height=26)
        bar.pack(side="bottom", fill="x")
        bar.pack_propagate(False)
        tk.Label(bar, textvariable=self.probe_var, bg="#1c1c20", fg="#9fd8ff",
                 font=("Menlo", 12), anchor="w").pack(side="left", padx=10)
        tk.Label(bar, textvariable=self.message_var, bg="#1c1c20", fg="#c9c9d2",
                 font=("PingFang SC", 11), anchor="e").pack(side="right", padx=10)

    # ------------------------------------------------------------- 状态装载
    def _load_demo(self):
        try:
            ws = build_demo_workspace()
        except Exception as exc:  # noqa: BLE001
            messagebox.showerror("生成自带合成图失败", str(exc))
            return
        self.load_workspace(ws)
        self.message_var.set("已载入自带合成图：8 个参考点 + 1 条保留段 + 4 个擦除区（含 1 处交叠）")

    def _import_image(self):
        path = filedialog.askopenfilename(
            title="选择要处理的扫描图片",
            filetypes=[("图片", "*.png *.jpg *.jpeg *.bmp *.webp *.tif *.tiff"),
                       ("所有文件", "*.*")])
        if not path:
            return
        try:
            rgb = np.asarray(Image.open(path).convert("RGB"))
        except Exception as exc:  # noqa: BLE001
            messagebox.showerror("图片读取失败", str(exc))
            return
        suggestions = suggest_references(rgb)
        refs = refs_from_suggestion(rgb, suggestions)
        ws = Workspace(name=Path(path).name, rgb=rgb, refs=refs, rules=[],
                       params=CleanParams(), policy="keep_wins", source_path=str(Path(path).resolve()))
        self.load_workspace(ws)
        self.message_var.set(f"已导入 {Path(path).name}（{rgb.shape[1]}×{rgb.shape[0]}），已自动放置参考点")

    def load_workspace(self, ws: Workspace):
        self.ws = ws
        self.tool.set("probe")
        self._on_tool_change()
        self.policy.set(ws.policy)
        self.var_gamma.set(ws.params.gamma)
        self.var_knee.set(ws.params.knee)
        self.var_chroma.set(ws.params.chroma_threshold)
        self.var_keep.set(ws.params.keep_strength)
        self.var_color_protect.set(ws.params.color_protect)
        self.preview_mode.set("checker")
        self.refresh_refs_panel()
        self.refresh_rules_panel()
        self.policy_hint.configure(text=POLICY_LABELS.get(ws.policy, ""))
        self.recompute()

    # ------------------------------------------------------------- 计算/渲染
    def sync_params(self):
        if self.ws is None:
            return
        p = self.ws.params
        p.gamma = float(self.var_gamma.get())
        p.knee = float(self.var_knee.get())
        p.chroma_threshold = float(self.var_chroma.get())
        p.keep_strength = float(self.var_keep.get())
        p.color_protect = bool(self.var_color_protect.get())
        self.ws.policy = self.policy.get()

    def schedule_recompute(self):
        self.sync_params()
        if self._recomp_job is not None:
            self.after_cancel(self._recomp_job)
        self._recomp_job = self.after(120, self.recompute)

    def _on_param_change(self):
        """滑块 / 开关变化：同步参数并防抖重算。"""
        self.schedule_recompute()

    def _schedule_render(self):
        if self._render_job is not None:
            self.after_cancel(self._render_job)
        self._render_job = self.after(90, self.render_views)

    def recompute(self):
        if self.ws is None:
            return
        self.sync_params()
        try:
            self.bundle = process_workspace(self.ws)
        except Exception as exc:  # noqa: BLE001
            self.message_var.set(f"计算失败: {type(exc).__name__}: {exc}")
            return
        self.render_views()
        self._update_overlap_status()

    def _update_overlap_status(self):
        if self.bundle is None:
            return
        n = int(self.bundle.final.overlap_mask.sum())
        pol = POLICY_LABELS.get(self.ws.policy if self.ws else "keep_wins", "")
        if n:
            self.overlap_var.set(f"【交叠】实质交叠像素 {n} px —— 当前规则：{pol}")
        else:
            self.overlap_var.set(f"当前无交叠选区。当前策略：{pol}")

    def _blend(self, view, color, mask_alpha):
        return _blend(view, color, mask_alpha)

    def build_left_full(self) -> np.ndarray:
        b = self.bundle
        f = b.final
        view = self.ws.rgb.astype(np.float32)
        view = self._blend(view, KEEP_COLOR, f.keep_mask * 0.30)
        view = self._blend(view, ERASE_COLOR, f.erase_mask * 0.26)
        overlap_hard = f.overlap_mask.astype(np.float32)
        view = self._blend(view, OVERLAP_COLOR, overlap_hard * 0.35)
        img = Image.fromarray(np.clip(view, 0, 255).astype(np.uint8), "RGB")
        draw = ImageDraw.Draw(img)
        font = load_font(15)
        for ref in self.ws.refs:
            x, y = ref.x, ref.y
            color = PAPER_REF_COLOR if ref.kind == "paper" else INK_REF_COLOR
            rad = 8
            draw.ellipse([x - rad, y - rad, x + rad, y + rad], outline=color, width=3)
            draw.ellipse([x - 2, y - 2, x + 2, y + 2], fill=color)
            tag = ref.id if ref.id[:1] in ("P", "I") and len(ref.id) <= 3 else \
                ("P" if ref.kind == "paper" else "I")
            draw.text((x + 11, y - 11), tag, fill=color, font=font,
                      stroke_width=2, stroke_fill=(0, 0, 0))
        return np.asarray(img, np.uint8)

    def build_right_full(self) -> np.ndarray:
        b = self.bundle
        base = "checker" if self.preview_mode.get() == "checker" else self.base_rgb
        return build_preview(self.ws.rgb, b.final.alpha, b.matte.out_rgb,
                             base=base, issues=b.issues,
                             show_markers=bool(self.show_markers.get()))

    def render_views(self):
        if self.ws is None or self.bundle is None:
            return
        self._left_full = self.build_left_full()
        self._right_full = self.build_right_full()
        self._show_array(self.canvas_left, self._left_full, "left")
        self._show_array(self.canvas_right, self._right_full, "right")

    def _show_array(self, canvas: tk.Canvas, arr: np.ndarray, which: str):
        cw = canvas.winfo_width()
        ch = canvas.winfo_height()
        if cw <= 4 or ch <= 4:
            cw, ch = 560, 420
        h, w = arr.shape[:2]
        scale = min(cw / w, ch / h)
        dw, dh = max(1, int(w * scale)), max(1, int(h * scale))
        resized = Image.fromarray(arr).resize((dw, dh), Image.Resampling.LANCZOS)
        photo = ImageTk.PhotoImage(resized)
        ox, oy = (cw - dw) // 2, (ch - dh) // 2
        canvas.delete("all")
        canvas.create_image(ox, oy, anchor="nw", image=photo)
        view = {"scale": scale, "ox": ox, "oy": oy, "w": w, "h": h}
        if which == "left":
            self._left_photo = photo
            self.left_view = view
        else:
            self._right_photo = photo
            self.right_view = view

    # ------------------------------------------------------------- 鼠标交互
    def _on_tool_change(self):
        hints = {
            "probe": "当前：探针（移动鼠标读像素）",
            "paper": "当前：加纸白参考 —— 在左图「干净底色」上点击",
            "ink": "当前：加纯墨参考 —— 在左图「黑墨芯」上点击",
            "keep": f"当前：保留淡线 —— 沿要保留的线段拖拽（画笔宽 {self.brush_width.get()}px）",
            "erase_rect": "当前：擦除矩形 —— 按住拖出矩形（纸纹/灰边）",
            "erase_brush": f"当前：擦除画笔 —— 涂抹要当纸纹擦去的区域（画笔宽 {self.brush_width.get()}px）",
        }
        self.tool_hint.configure(text=hints.get(self.tool.get(), ""))
        cur = "crosshair" if self.tool.get() != "probe" else "arrow"
        self.canvas_left.configure(cursor=cur)

    def _event_xy(self, event, view: dict | None):
        if not view:
            return None
        x = (event.x - view["ox"]) / view["scale"]
        y = (event.y - view["oy"]) / view["scale"]
        xi, yi = int(np.floor(x)), int(np.floor(y))
        if 0 <= xi < view["w"] and 0 <= yi < view["h"]:
            return xi, yi
        return None

    def _on_press(self, event):
        xy = self._event_xy(event, self.left_view)
        if xy is None or self.ws is None:
            return
        tool = self.tool.get()
        x, y = xy
        if tool == "paper":
            self._add_ref("paper", x, y)
        elif tool == "ink":
            self._add_ref("ink", x, y)
        elif tool == "erase_rect":
            self._drag = {"kind": "rect", "start": xy, "end": xy}
        elif tool in ("keep", "erase_brush"):
            self._drag = {"kind": tool, "pts": [xy]}

    def _on_drag(self, event):
        xy = self._event_xy(event, self.left_view)
        if xy is None:
            return
        if self._drag is None:
            self._on_hover(event, "left")
            return
        drag = self._drag
        canvas = self.canvas_left
        canvas.delete("rubber")
        view = self.left_view
        if drag["kind"] == "rect":
            drag["end"] = xy
            (x0, y0), (x1, y1) = drag["start"], xy
            sx0 = view["ox"] + min(x0, x1) * view["scale"]
            sy0 = view["oy"] + min(y0, y1) * view["scale"]
            sx1 = view["ox"] + max(x0, x1) * view["scale"]
            sy1 = view["oy"] + max(y0, y1) * view["scale"]
            canvas.create_rectangle(sx0, sy0, sx1, sy1, outline="#ff5050",
                                    width=2, tags="rubber")
        else:
            pts = drag["pts"]
            if not pts or abs(xy[0] - pts[-1][0]) + abs(xy[1] - pts[-1][1]) > 1:
                pts.append(xy)
            screen = [(view["ox"] + px * view["scale"],
                       view["oy"] + py * view["scale"]) for px, py in pts]
            color = "#2ecc71" if drag["kind"] == "keep" else "#ff5050"
            width = max(2, int(self.brush_width.get() * view["scale"]))
            if len(screen) >= 2:
                canvas.create_line(screen, fill=color, width=width,
                                   capstyle="round", joinstyle="round", tags="rubber")
            else:
                sx, sy = screen[0]
                r = width / 2
                canvas.create_oval(sx - r, sy - r, sx + r, sy + r,
                                   fill=color, outline=color, tags="rubber")
        self._update_probe(xy)

    def _on_release(self, _event):
        drag = self._drag
        self._drag = None
        self.canvas_left.delete("rubber")
        if not drag or self.ws is None:
            return
        if drag["kind"] == "rect":
            (x0, y0), (x1, y1) = drag["start"], drag["end"]
            rect = [min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1)]
            if rect[2] - rect[0] < 3 or rect[3] - rect[1] < 3:
                return
            self._add_rule("erase", {"type": "rect",
                                    "rect": [float(v) for v in rect]},
                           name="擦除矩形")
        else:
            pts = drag["pts"]
            if len(pts) == 1:
                pts = [pts[0], pts[0]]
            kind = "keep" if drag["kind"] == "keep" else "erase"
            self._add_rule(kind, {
                "type": "stroke",
                "points": [[float(x), float(y)] for x, y in pts],
                "width": float(self.brush_width.get()),
            }, name="保留线段" if kind == "keep" else "擦除画笔")

    def _on_hover(self, event, which: str):
        view = self.left_view if which == "left" else self.right_view
        self._update_probe(self._event_xy(event, view))

    def _update_probe(self, xy):
        if xy is None or self.bundle is None or self.ws is None:
            return
        x, y = xy
        rgb = self.ws.rgb[y, x]
        b = self.bundle
        a_est = float(b.matte.alpha[y, x])
        a_fin = float(b.final.alpha[y, x])
        or_, og, ob = (int(v) for v in b.matte.out_rgb[y, x])
        flags = []
        if b.issues.double_edge[y, x]:
            flags.append("疑似双重扣边")
        if b.issues.doubtful[y, x]:
            flags.append("存疑")
        if b.final.overlap_mask[y, x]:
            flags.append("选区交叠")
        if b.final.keep_mask[y, x] > 0.5:
            flags.append("保留区")
        if b.final.erase_mask[y, x] > 0.5:
            flags.append("擦除区")
        self.probe_var.set(
            f"({x:4d},{y:3d}) 原RGB=({int(rgb[0]):3d},{int(rgb[1]):3d},{int(rgb[2]):3d}) "
            f"估计α={a_est:.3f} 最终α={a_fin:.3f} "
            f"导出RGBA=({or_:3d},{og:3d},{ob:3d},{int(round(a_fin * 255)):3d}) "
            f"标记：{'、'.join(flags) if flags else '无'}")

    # ------------------------------------------------------------- 增删状态
    def _add_ref(self, kind: str, x: int, y: int):
        self._new_ref_n += 1
        if kind == "paper":
            rid = f"NP{self._new_ref_n}"
            name = f"纸白参考{self._new_ref_n}"
        else:
            rid = f"NI{self._new_ref_n}"
            name = f"纯墨参考{self._new_ref_n}"
        ref = Ref(id=rid, kind=kind, x=x, y=y,
                  color=tuple(int(v) for v in self.ws.rgb[y, x]),  # type: ignore[arg-type]
                  name=name)
        # 用邻域中位色替换单点色，与 make_ref 保持一致
        from .core import make_ref
        ref = make_ref(rid, kind, x, y, self.ws.rgb, name=name)
        self.ws.refs.append(ref)
        self.refresh_refs_panel()
        self.schedule_recompute()
        self.message_var.set(f"已添加{name} @({x},{y})，当前共 {len(self.ws.refs)} 个参考")

    def _add_rule(self, kind: str, shape: dict, name: str):
        self._new_rule_n += 1
        rid = f"{'KR' if kind == 'keep' else 'ER'}{self._new_rule_n}"
        order = max([r.order for r in self.ws.rules] + [-1]) + 1
        rule = Rule(id=rid, kind=kind, shape=shape, name=f"{name}{self._new_rule_n}",
                    order=order)
        self.ws.rules.append(rule)
        self.refresh_rules_panel()
        self.schedule_recompute()
        self.message_var.set(f"已添加规则 {rule.name}；可在「② 选区规则」里勾选开关或删除")

    # ------------------------------------------------------------- 导出动作
    def _export_png(self):
        if self.ws is None or self.bundle is None:
            messagebox.showinfo("提示", "请先载入或导入图片")
            return
        src = Path(self.ws.source_path) if self.ws.source_path else None
        initial = (src.stem if src else "lineclean_demo") + "_transparent.png"
        path = filedialog.asksaveasfilename(
            title="保存实际透明的 PNG", defaultextension=".png",
            initialfile=initial, filetypes=[("PNG", "*.png")])
        if not path:
            return
        try:
            png_path = export_transparent_png(path, self.bundle.matte.out_rgb,
                                              self.bundle.final.alpha)
            meta_path = Path(path).with_suffix(".meta.json")
            write_metadata(meta_path, workspace_meta(self.ws, self.bundle, png_path))
        except Exception as exc:  # noqa: BLE001
            messagebox.showerror("导出失败", str(exc))
            return
        h, w = self.ws.rgb.shape[:2]
        self.export_info.set(
            f"已保存 {png_path}\n尺寸 {w}×{h}（与原图一致），RGBA 真透明；\n"
            f"元数据 {meta_path}")
        self.message_var.set(f"已导出透明图: {png_path}")
        messagebox.showinfo("导出完成",
                            f"透明 PNG：\n{png_path}\n\n尺寸：{w}×{h}（与原图一致）\n"
                            f"元数据：\n{meta_path}\n\n可在任意底板上合成检查软边。")

    def _export_comparison(self):
        if self._left_full is None or self._right_full is None:
            return
        path = filedialog.asksaveasfilename(
            title="保存并排对照图", defaultextension=".png",
            initialfile="lineclean_side_by_side.png", filetypes=[("PNG", "*.png")])
        if not path:
            return
        cmp_img = side_by_side(self._left_full, self._right_full,
                               left_label="彩扫原图 + 参考/选区",
                               right_label="透明底预览（当前底板/标记）")
        save_png(cmp_img, path)
        self.export_info.set(f"并排对照已保存：{path}")
        self.message_var.set(f"已导出对照图: {path}")

    def _generate_samples(self):
        outdir = filedialog.askdirectory(title="选择固定小样输出目录（会建 samples 子目录）")
        if not outdir:
            return
        target = Path(outdir) / "lineclean_samples"
        self.message_var.set("正在生成白衬/彩衬/细线小样并逐像素读数…")
        self.update_idletasks()
        try:
            report = run_fixed_samples(target)
        except Exception as exc:  # noqa: BLE001
            messagebox.showerror("小样生成失败", str(exc))
            return
        lines = [f"{s['title']}: α MAE={s['alpha_mae_vs_gt']:.4f}, "
                 f"导出 {s['png_size']} 真透明={s['png_has_alpha']}"
                 for s in report["samples"]]
        self.export_info.set(f"固定小样已输出到 {target}\n" + "\n".join(lines))
        self.message_var.set(f"固定小样与读数 CSV 已生成：{target}")
        messagebox.showinfo("固定小样完成",
                            f"输出目录：{target}\n\n" + "\n".join(lines) +
                            "\n\n逐像素读数见 pixel_readout_all_samples.csv，"
                            "联系表 fixed_samples_contact_sheet.png")


def launch():
    app = LineCleanApp()
    app.mainloop()


if __name__ == "__main__":
    launch()
