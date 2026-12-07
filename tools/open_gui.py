"""带预设启动 GUI, 便于截图/演示:
CMYK_METHOD=ucr|prop|none  CMYK_LIMIT=300  python3 -m tools.open_gui
"""

import os
import tkinter as tk

from cmyk_preview import core
from cmyk_preview.app import App, DEFAULT_LIMIT


def main():
    root = tk.Tk()
    app = App(root)
    method = os.environ.get("CMYK_METHOD")
    if method in (core.METHOD_UCR, core.METHOD_PROPORTIONAL, core.METHOD_NONE):
        app.method_var.set(method)
    limit = os.environ.get("CMYK_LIMIT")
    if limit:
        app.limit_var.set(float(limit))
    protect = os.environ.get("CMYK_PROTECT")
    if protect:
        # x0,y0,x1,y1;x0,y0,x1,y1
        for item in protect.split(";"):
            app.protected_rects.append(tuple(int(v) for v in item.split(",")))
    app.recompute()
    root.mainloop()


if __name__ == "__main__":
    main()
