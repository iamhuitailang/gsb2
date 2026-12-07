"""GUI 冒烟测试: 不 mainloop, 构建窗口并模拟参数变化/圈选/导出。"""

import os
import tempfile

import numpy as np

from cmyk_preview import core
from cmyk_preview.app import App, DEFAULT_LIMIT


def run():
    import tkinter as tk
    root = tk.Tk()
    app = App(root)

    s = app.sample
    # 初始状态: 默认上限 300, 样例中确有超额 (370/340 深块、330 字形、渐变高端)
    assert app.report.stats["exceed"] > 0
    # 恰好 300 的边界像素不算超额
    for name in ("边界_恰好300_CMYK", "边界_恰好300_CMY"):
        x, y = s.anchors[name]
        assert not app.report.exceed_mask[y, x], name

    # 切换所有视图与叠加模式, 渲染不应报错
    for mode in view_modes():
        app.view_mode.set(mode)
        app.refresh()
    for overlay in ("none", "exceed", "changed", "unresolved", "drop"):
        app.overlay_mode.set(overlay)
        app.refresh()

    # 方式一 -> 方式二: 小字留边进入保护, 未解决列表非空且带原因
    app.method_var.set(core.METHOD_UCR)
    app.recompute()
    assert app.report.unresolved_mask[s.text_mask].all()
    reasons = [c.reason for c in app.components if c.reason]
    assert any("小字留边" in r for r in reasons), reasons
    # 方式二比方式一保住更多 K
    x, y = s.anchors["大片深块370"]
    k_ucr = app.report.plates_out[3, y, x]
    app.method_var.set(core.METHOD_PROPORTIONAL)
    app.recompute()
    k_prop = app.report.plates_out[3, y, x]
    assert k_ucr > k_prop, (k_ucr, k_prop)

    # 反复改上限: 结果始终从原图重算, 深块处理后恰好等于新上限
    for lim in (280, 260, 300, 320):
        app.limit_var.set(lim)
        app.recompute()
        total = app.report.plates_out[:, y, x].sum()
        if 370 > lim:
            assert abs(total - lim) < 1e-7, (lim, total)
    app.limit_var.set(DEFAULT_LIMIT)
    app.recompute()

    # 手动保护区: 圈住深块 B, 那里保持未解决
    app.protected_rects.append((120, 150, 240, 200))
    app.recompute()
    bx, by = s.anchors["深块340"]
    assert app.report.unresolved_mask[by, bx]
    assert not app.report.changed_mask[by, bx]
    app.clear_protected()

    # 导出四张版图 + CSV
    with tempfile.TemporaryDirectory() as tmp:
        paths = core.export_plates(app.report.plates_out, tmp)
        assert len(paths) == 4 and all(os.path.exists(p) for p in paths)
        csv_path = os.path.join(tmp, "a.csv")
        core.export_anchor_csv(csv_path, s.anchors, s.plates,
                               app.report.plates_out, app.report.limit)
        assert os.path.getsize(csv_path) > 0

    # 模拟一次圈选事件的坐标换算
    class Evt:
        x, y = 10 * 2 + 1, 12 * 2 + 1
    assert app._to_image_xy(Evt()) == (10, 12)

    # 未解决列表点击定位
    app.method_var.set(core.METHOD_UCR)
    app.recompute()
    if app.components:
        app.unresolved_list.selection_clear(0, "end")
        app.unresolved_list.selection_set(0)
        app._on_select_component(None)
        assert app.highlight_rect == app.components[0].bbox

    root.destroy()
    print("GUI smoke test OK")


def view_modes():
    from cmyk_preview import view
    return view.VIEW_MODES


if __name__ == "__main__":
    run()
