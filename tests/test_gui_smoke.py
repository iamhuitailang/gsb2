"""GUI 构造与一次完整重算的冒烟测试（无显示环境自动跳过）。"""

import numpy as np
import pytest
import tkinter as tk
from PIL import Image

from lineclean.export import export_transparent_png


@pytest.fixture(scope="module")
def display_available():
    try:
        root = tk.Tk()
    except Exception:
        pytest.skip("当前环境无窗口服务器，跳过 GUI 冒烟")
    else:
        root.destroy()
        return True


def test_app_builds_loads_demo_and_exports(display_available, tmp_path):
    from lineclean.app import LineCleanApp

    app = LineCleanApp()
    try:
        app.update_idletasks()
        app._load_demo()          # 直接装载自带合成图（等价于启动后的 after 回调）
        app.update_idletasks()
        app.update()
        assert app.ws is not None and app.bundle is not None
        assert len(app.ws.refs) >= 7
        assert len(app.ws.rules) >= 4

        # 模拟关掉一个参考后重算
        app.ws.refs[0].enabled = False
        app.schedule_recompute()
        app.update()
        app.after(200)
        app.update()

        # 切换预览底板与标记开关，渲染不应报错
        app.preview_mode.set("base")
        app.show_markers.set(False)
        app.render_views()
        app.update()
        assert app._left_full is not None and app._right_full is not None

        out = tmp_path / "gui_export.png"
        export_transparent_png(out, app.bundle.matte.out_rgb, app.bundle.final.alpha)
        assert out.exists()
        rgba = np.asarray(Image.open(out).convert("RGBA"))
        assert rgba.shape[:2] == (660, 960)
    finally:
        app.destroy()
