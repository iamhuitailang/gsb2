"""本地 Web 服务：只依赖标准库 http.server，图像处理交给 numpy/PIL。

启动：python -m seam_checker [--port 8765] [--no-browser]
所有状态保存在进程内，监听 127.0.0.1，不对外暴露。
"""
from __future__ import annotations

import argparse
import base64
import io
import json
import threading
import uuid
import webbrowser
from email.parser import BytesParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np
from PIL import Image

from . import analysis as an
from . import markup
from . import patterns
from .geometry import (TRANSFORMS, as_array, compose_grid, roll_tile,
                       transform)

WEB_DIR = Path(__file__).parent / "web"
STORE_LOCK = threading.Lock()
STORE: dict[str, bytes] = {}
TEXT_STORE: dict[str, tuple[str, bytes]] = {}


# ---------------------------------------------------------------- 会话状态

def new_state(pattern: dict, src: np.ndarray):
    h, w = src.shape[:2]
    return {
        "source": src,
        "source_name": pattern.get("name", "内置纹样"),
        "source_kind": pattern.get("kind", "builtin"),
        "is_square": h == w,
        "src_h": h, "src_w": w,
        "cols": 3, "rows": 3,
        "cells": [{"rot": 0, "flip_h": False} for _ in range(9)],
        "shift_y": 0, "shift_x": 0,
        "color_limit": 60, "angle_limit": 25,
        "alpha_limit": 16, "sparse_tile": 0.25,
        "long_min": 6, "margin": 4,
        "show_color": True, "show_orientation": True,
        "show_limited": True, "show_seams": True,
        "cut_axis": "v",
        "corner": [0, 0],
    }


def effective_cells(state):
    n = state["cols"] * state["rows"]
    return state["cells"][:n]


def build_tiles(state):
    """逐块做旋转/镜像，再统一应用周期换起点。"""
    src = state["source"]
    tiles, metas = [], []
    for cell in effective_cells(state):
        t = transform(src, cell["rot"], cell["flip_h"])
        t = roll_tile(t, state["shift_y"], state["shift_x"])
        tiles.append(t)
        metas.append({"rot": cell["rot"], "flip_h": cell["flip_h"],
                      "src_h": state["src_h"], "src_w": state["src_w"]})
    return tiles, metas


def run_analysis(state):
    tiles, metas = build_tiles(state)
    canvas = compose_grid(tiles, state["cols"], state["rows"])
    report = an.analyze(
        tiles, state["cols"], state["rows"], metas,
        color_limit=state["color_limit"],
        angle_limit=state["angle_limit"],
        alpha_limit=state["alpha_limit"],
        sparse_tile=state["sparse_tile"],
        long_min=state["long_min"], margin=state["margin"])
    return tiles, canvas, report


def store_png(img: Image.Image) -> str:
    token = uuid.uuid4().hex
    with STORE_LOCK:
        STORE[token] = markup.to_png_bytes(img)
    return token


def store_array_png(arr: np.ndarray) -> str:
    return store_png(Image.fromarray(arr, "RGBA"))


# ---------------------------------------------------------------- 多部分解析

def parse_multipart(body: bytes, content_type: str):
    """最小 multipart/form-data 解析，返回 {name: (filename, data)}。"""
    header = f"Content-Type: {content_type}\r\n\r\n".encode()
    msg = BytesParser().parsebytes(header + body)
    out = {}
    if not msg.is_multipart():
        return out
    for part in msg.walk():
        disp = part.get("Content-Disposition")
        if disp is None:
            continue  # 根容器等没有表单字段名的部分
        name = part.get_param("name", header="content-disposition")
        filename = part.get_param("filename", header="content-disposition")
        payload = part.get_payload(decode=True) or b""
        out[name] = (filename, payload)
    return out


# ---------------------------------------------------------------- 业务处理

def load_builtin(payload):
    key = payload.get("pattern", "folded")
    size = int(payload.get("size", 96))
    transparent = bool(payload.get("transparent", False))
    noisy = bool(payload.get("noisy_edges", False))
    if key == "diagonal":
        src = patterns.diagonal(size, transparent=transparent)
    elif key == "folded":
        src = patterns.folded_diagonal(size, transparent=transparent)
    elif key == "dots":
        src = patterns.dots(size, transparent=transparent, noisy_edges=noisy)
    elif key == "interlace":
        src = patterns.interlace(size, transparent=transparent)
    else:
        raise ValueError(f"未知内置纹样: {key}")
    sid = uuid.uuid4().hex
    state = new_state({"name": patterns.BUILTINS[key][0],
                       "kind": "builtin"}, src)
    SESSIONS[sid] = state
    return sid, state


def handle_analyze(state):
    tiles, canvas, report = run_analysis(state)
    clean_token = store_png(markup.render_clean(canvas))
    marked_token = store_png(markup.render_marked(
        canvas, report, state["cols"], state["rows"],
        show_color=state["show_color"],
        show_orientation=state["show_orientation"],
        show_limited=state["show_limited"],
        show_seams=state["show_seams"]))
    tile_tokens = [store_array_png(t) for t in tiles]
    return {"report": report, "clean_token": clean_token,
            "marked_token": marked_token, "tile_tokens": tile_tokens,
            "cols": state["cols"], "rows": state["rows"],
            "is_square": state["is_square"],
            "tile_size": [tiles[0].shape[0], tiles[0].shape[1]],
            "cells": effective_cells(state)}


def handle_cuts(state):
    axis = state.get("cut_axis", "v")
    cell0 = state["cells"][0]
    base = transform(state["source"], cell0["rot"], cell0["flip_h"])
    base = roll_tile(base, state["shift_y"], state["shift_x"])
    best, worst = an.cut_candidates(
        base, axis, color_limit=state["color_limit"],
        angle_limit=state["angle_limit"],
        alpha_limit=state["alpha_limit"], long_min=state["long_min"],
        margin=state["margin"])
    return {"axis": axis, "best": best, "worst": worst,
            "length": base.shape[1] if axis == "v" else base.shape[0]}


def handle_contrast(payload):
    """折向斜线 vs 正确平铺斜线的对照页数据。"""
    size = int(payload.get("size", 96))
    out = {}
    for key in ("folded", "diagonal"):
        src = (patterns.folded_diagonal(size) if key == "folded"
               else patterns.diagonal(size))
        st = new_state({"name": key, "kind": "builtin"}, src)
        st["cols"] = st["rows"] = 3
        tiles, canvas, report = run_analysis(st)
        img = markup.render_marked(canvas, report, 3, 3)
        out[key] = {
            "token": store_png(img),
            "clean_token": store_png(markup.render_clean(canvas)),
            "summary": report["summary"],
            "orientation_flags": [
                f for f in report["flags"] if f["kind"] == "orientation"],
        }
    return out


SESSIONS: dict[str, dict] = {}


# ---------------------------------------------------------------- HTTP

class Handler(BaseHTTPRequestHandler):
    server_version = "SeamChecker/0.1"

    def log_message(self, fmt, *args):  # 安静一点
        pass

    def _send_json(self, obj, status=200):
        data = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _send_png(self, data):
        self.send_response(200)
        self.send_header("Content-Type", "image/png")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _state(self):
        sid = self.headers.get("X-Session-Id", "")
        return SESSIONS.get(sid), sid

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/" or path == "/index.html":
            return self._static("index.html", "text/html; charset=utf-8")
        if path.startswith("/static/"):
            name = Path(path).name
            ctype = ("application/javascript; charset=utf-8"
                     if name.endswith(".js") else "text/css; charset=utf-8")
            return self._static(name, ctype)
        if path.startswith("/img/"):
            token = path.split("/")[-1]
            with STORE_LOCK:
                data = STORE.get(token)
            if data is None:
                return self._send_json({"error": "图片已过期，请重新分析"}, 404)
            return self._send_png(data)
        if path.startswith("/text/"):
            token = path.split("/")[-1]
            with STORE_LOCK:
                entry = TEXT_STORE.get(token)
            if entry is None:
                return self._send_json({"error": "报告已过期"}, 404)
            media_type, data = entry
            self.send_response(200)
            self.send_header("Content-Type", f"{media_type}; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        self._send_json({"error": "not found"}, 404)

    def _static(self, name, ctype):
        fp = WEB_DIR / name
        if not fp.exists():
            return self._send_json({"error": "静态资源缺失"}, 404)
        data = fp.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        length = int(self.headers.get("Content-Length", 0))
        body = self.rfile.read(length) if length else b""
        ctype = self.headers.get("Content-Type", "")
        try:
            if path == "/api/session/builtin":
                payload = json.loads(body or b"{}")
                sid, state = load_builtin(payload)
                return self._after_session(sid, state)
            if path == "/api/session/upload":
                return self._upload(body, ctype)
            if path == "/api/analyze":
                state, sid = self._state()
                if state is None:
                    return self._send_json({"error": "会话失效"}, 410)
                payload = json.loads(body or b"{}")
                _apply_settings(state, payload)
                return self._send_json({"session": sid,
                                        **handle_analyze(state)})
            if path == "/api/cell":
                state, sid = self._state()
                if state is None:
                    return self._send_json({"error": "会话失效"}, 410)
                payload = json.loads(body or b"{}")
                return self._update_cell(state, payload)
            if path == "/api/cuts":
                state, _ = self._state()
                if state is None:
                    return self._send_json({"error": "会话失效"}, 410)
                payload = json.loads(body or b"{}")
                state["cut_axis"] = payload.get("axis", state["cut_axis"])
                return self._send_json(handle_cuts(state))
            if path == "/api/export":
                state, _ = self._state()
                if state is None:
                    return self._send_json({"error": "会话失效"}, 410)
                payload = json.loads(body or b"{}")
                _apply_settings(state, payload)
                return self._export(state)
            if path == "/api/contrast":
                payload = json.loads(body or b"{}")
                return self._send_json(handle_contrast(payload))
            self._send_json({"error": "not found"}, 404)
        except Exception as exc:  # 本地工具：把错误直接抛给前端
            self._send_json({"error": f"{type(exc).__name__}: {exc}"}, 500)

    def _after_session(self, sid, state):
        self._send_json({"session": sid, **handle_analyze(state),
                         "source_name": state["source_name"],
                         "source_kind": state["source_kind"]})

    def _upload(self, body, ctype):
        if "multipart/form-data" not in ctype:
            return self._send_json({"error": "需要 multipart 上传"}, 400)
        parts = parse_multipart(body, ctype)
        if "file" not in parts:
            return self._send_json({"error": "缺少 file 字段"}, 400)
        filename, data = parts["file"]
        try:
            with Image.open(io.BytesIO(data)) as im:
                src = as_array(im.convert("RGBA"))
        except Exception as exc:
            return self._send_json({"error": f"图片读取失败: {exc}"}, 400)
        sid = uuid.uuid4().hex
        state = new_state({"name": filename or "上传的 PNG",
                           "kind": "upload"}, src)
        SESSIONS[sid] = state
        self._after_session(sid, state)

    def _update_cell(self, state, payload):
        idx = int(payload["index"])
        n = state["cols"] * state["rows"]
        if not 0 <= idx < n:
            return self._send_json({"error": "瓦片序号越界"}, 400)
        cell = state["cells"][idx]
        if "rot" in payload:
            r = int(payload["rot"]) % 4
            if r in (1, 3) and not state["is_square"]:
                return self._send_json(
                    {"error": "非方形瓦片不能旋转 90/270 度（尺寸会错位）"},
                    400)
            cell["rot"] = r
        if "flip_h" in payload:
            cell["flip_h"] = bool(payload["flip_h"])
        if payload.get("reset_all"):
            for c in state["cells"]:
                c["rot"] = 0; c["flip_h"] = False
        self._send_json({"session": self.headers.get("X-Session-Id", ""),
                         **handle_analyze(state)})

    def _export(self, state):
        tiles, canvas, report = run_analysis(state)
        marked = markup.render_marked(
            canvas, report, state["cols"], state["rows"],
            show_color=state["show_color"],
            show_orientation=state["show_orientation"],
            show_limited=state["show_limited"],
            show_seams=state["show_seams"])
        clean = markup.render_clean(canvas)
        report_text = json.dumps(report, ensure_ascii=False, indent=2)
        return self._send_json({
            "marked_token": store_png(marked),
            "clean_token": store_png(clean),
            "report_token": store_text("application/json", report_text),
        })


def store_text(media_type: str, text: str) -> str:
    token = uuid.uuid4().hex
    with STORE_LOCK:
        TEXT_STORE[token] = (media_type, text.encode("utf-8"))
    return token


def _apply_settings(state, payload):
    int_keys = ("cols", "rows", "color_limit", "angle_limit", "alpha_limit",
                "shift_y", "shift_x", "long_min", "margin")
    float_keys = ("sparse_tile",)
    bool_keys = ("show_color", "show_orientation", "show_limited",
                 "show_seams")
    old_n = state["cols"] * state["rows"]
    for k in int_keys:
        if k in payload and payload[k] is not None:
            state[k] = int(payload[k])
    for k in float_keys:
        if k in payload and payload[k] is not None:
            state[k] = float(payload[k])
    for k in bool_keys:
        if k in payload:
            state[k] = bool(payload[k])
    if not (2 <= state["cols"] <= 9 and 2 <= state["rows"] <= 9):
        raise ValueError("行列数需在 2..9 之间")
    n = state["cols"] * state["rows"]
    if not 4 <= n <= 9:
        raise ValueError("平铺块数需在 4 至 9 块之间")
    if n > old_n:
        for _ in range(n - len(state["cells"])):
            state["cells"].append({"rot": 0, "flip_h": False})
    state["shift_y"] %= state["src_h"]
    state["shift_x"] %= state["src_w"]


def serve(port=8765, open_browser=True):
    httpd = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    url = f"http://127.0.0.1:{port}/"
    print(f"拼接检查服务已启动: {url}  (Ctrl+C 退出)")
    if open_browser:
        threading.Timer(0.4, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n已退出")
    finally:
        httpd.server_close()


def main(argv=None):
    ap = argparse.ArgumentParser(description="有方向无缝纹样拼接检查页")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--no-browser", action="store_true")
    args = ap.parse_args(argv)
    serve(args.port, open_browser=not args.no_browser)


if __name__ == "__main__":
    main()
