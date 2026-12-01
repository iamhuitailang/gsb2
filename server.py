#!/usr/bin/env python3
"""本地短片质检台 —— 后端服务（仅标准库）。

用法: python3 server.py [--port 8765]
然后浏览器打开 http://127.0.0.1:8765
"""
import argparse
import io
import json
import mimetypes
import os
import re
import threading
import time
import uuid
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs, unquote

import qc_core

ROOT = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(ROOT, "data")
RUNS_DIR = os.path.join(DATA_DIR, "runs")
MARKS_FILE = os.path.join(DATA_DIR, "marks.json")
STATIC_DIR = os.path.join(ROOT, "static")

os.makedirs(RUNS_DIR, exist_ok=True)

_lock = threading.Lock()


# ---------- 运行记录（每轮检查独立保存，互不覆盖） ----------

def _run_dir(run_id):
    return os.path.join(RUNS_DIR, run_id)


def _load_json(path, default):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


def _save_json(path, obj):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


def list_runs():
    runs = []
    for rid in sorted(os.listdir(RUNS_DIR), reverse=True):
        r = _load_json(os.path.join(_run_dir(rid), "run.json"), None)
        if r:
            runs.append(r)
    return runs


def load_run(run_id):
    if not re.fullmatch(r"[\w-]+", run_id or ""):
        return None
    return _load_json(os.path.join(_run_dir(run_id), "run.json"), None)


def save_run(run):
    _save_json(os.path.join(_run_dir(run["id"]), "run.json"), run)


# ---------- 人工允许标记（跨轮次保留） ----------

def load_marks():
    return _load_json(MARKS_FILE, {"marks": []})["marks"]


def save_marks(marks):
    _save_json(MARKS_FILE, {"marks": marks})


def _covered_by_mark(start, end, marks):
    """区间被某个允许标记覆盖（中心落入或重叠过半）时返回该标记。"""
    mid = (start + end) / 2
    for m in marks:
        if m["start"] <= mid <= m["end"]:
            return m
    for m in marks:
        ov = min(end, m["end"]) - max(start, m["start"])
        if ov > 0 and ov >= (end - start) * 0.5:
            return m
    return None


def _overlap(a, b):
    return min(a[1], b[1]) - max(a[0], b[0]) > 0.05


def build_report(run):
    """把原始检测结果 + 人工标记 + 与上一轮对比组装成报告视图。

    - 被人工标记覆盖的区间移入 allowed（保留位置，标明"已允许"）
    - 上一轮有、本轮消失的区间移入 removed 并注明原因
    """
    marks = load_marks()
    prev_by_file = {}
    for r in list_runs():
        if r["created"] >= run["created"] or r["status"] != "done":
            continue
        for f in r["files"]:
            prev_by_file.setdefault(f["file_id"], f)
        break  # 只和最近一轮已完成的检查对比

    report = dict(run)
    files = []
    for f in run["files"]:
        f = dict(f)
        fmarks = [m for m in marks if m["file_id"] == f["file_id"]]
        active, allowed = {}, {}
        for kind, ivs in (f.get("intervals") or {}).items():
            active[kind], allowed[kind] = [], []
            for s, e in ivs:
                m = _covered_by_mark(s, e, fmarks)
                if m:
                    allowed[kind].append({"start": s, "end": e, "note": m.get("note", "")})
                else:
                    active[kind].append([s, e])
        removed = []
        prev = prev_by_file.get(f["file_id"])
        if prev and prev.get("intervals"):
            for kind, ivs in prev["intervals"].items():
                for s, e in ivs:
                    if any(_overlap([s, e], cur) for cur in (f.get("intervals") or {}).get(kind, [])):
                        continue
                    m = _covered_by_mark(s, e, fmarks)
                    removed.append({
                        "kind": kind, "start": s, "end": e,
                        "reason": "人工标记为允许" if m else "低于当前阈值或检测条件变化",
                    })
        f["active"] = active
        f["allowed"] = allowed
        f["removed"] = removed
        files.append(f)
    report["files"] = files
    return report


# ---------- 后台分析 ----------

def analyze_run(run):
    run["status"] = "running"
    save_run(run)
    thumbs_dir = os.path.join(_run_dir(run["id"]), "thumbs")
    for f in run["files"]:
        f["status"] = "analyzing"
        save_run(run)
        path = f["path"]
        meta = qc_core.probe(path) if os.path.isfile(path) else None
        if meta is None:
            f["status"] = "corrupt"
            f["error"] = "无法读取/解析文件（可能已损坏或不是有效视频）"
            save_run(run)
            continue
        f.update(meta)
        intervals, errors = qc_core.detect(path, run["params"], meta)
        f["intervals"] = intervals
        f["errors"] = errors
        f["status"] = "partial" if ("video" in errors or (
            "audio" in errors and errors["audio"] != "no_audio_stream")) else "done"
        thumbs = {}
        for kind, ivs in intervals.items():
            for i, (s, e) in enumerate(ivs):
                name = f"{f['file_id']}_{kind}_{i}.jpg"
                if qc_core.make_thumb(path, (s + e) / 2, os.path.join(thumbs_dir, name)):
                    thumbs[f"{kind}_{i}"] = f"thumbs/{name}"
        f["thumbs"] = thumbs
        save_run(run)
    run["status"] = "done"
    run["finished"] = time.strftime("%Y-%m-%d %H:%M:%S")
    save_run(run)


def start_run(paths, params):
    p = dict(qc_core.DEFAULT_PARAMS)
    for k, v in (params or {}).items():
        if isinstance(v, dict) and k in p and isinstance(p[k], dict):
            p[k].update(v)
        elif k in p:
            p[k] = v
    run = {
        "id": time.strftime("%Y%m%d-%H%M%S-") + uuid.uuid4().hex[:4],
        "created": time.time(),
        "created_str": time.strftime("%Y-%m-%d %H:%M:%S"),
        "params": p,
        "status": "pending",
        "files": [{"path": os.path.abspath(x), "file_id": qc_core.file_id_for(x),
                   "name": os.path.basename(x), "status": "pending"} for x in paths],
    }
    os.makedirs(_run_dir(run["id"]), exist_ok=True)
    save_run(run)
    threading.Thread(target=analyze_run, args=(run,), daemon=True).start()
    return run


# ---------- HTTP ----------

class Handler(BaseHTTPRequestHandler):
    server_version = "QCDesk/1.0"

    def log_message(self, *a):
        pass

    # -- 响应辅助 --
    def _json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(n) or b"{}") if n else {}

    def _send_file(self, path, content_type=None):
        if not os.path.isfile(path):
            return self._json({"error": "not found"}, 404)
        ctype = content_type or mimetypes.guess_type(path)[0] or "application/octet-stream"
        size = os.path.getsize(path)
        rng = self.headers.get("Range")
        start, end = 0, size - 1
        code = 200
        if rng:
            m = re.match(r"bytes=(\d*)-(\d*)", rng)
            if m:
                if m.group(1):
                    start = int(m.group(1))
                if m.group(2):
                    end = min(int(m.group(2)), size - 1)
                code = 206
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(end - start + 1))
        if code == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        with open(path, "rb") as fp:
            fp.seek(start)
            remain = end - start + 1
            while remain > 0:
                chunk = fp.read(min(1 << 16, remain))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remain -= len(chunk)

    # -- 路由 --
    def do_GET(self):
        u = urlparse(self.path)
        q = parse_qs(u.query)
        path = u.path
        if path == "/":
            return self._send_file(os.path.join(STATIC_DIR, "index.html"), "text/html; charset=utf-8")
        if path.startswith("/static/"):
            fp = os.path.normpath(os.path.join(STATIC_DIR, path[len("/static/"):]))
            if fp.startswith(STATIC_DIR):
                return self._send_file(fp)
            return self._json({"error": "forbidden"}, 403)
        if path == "/api/params":
            return self._json(qc_core.DEFAULT_PARAMS)
        if path == "/api/runs":
            return self._json({"runs": [
                {"id": r["id"], "created_str": r.get("created_str"), "status": r["status"],
                 "params": r["params"], "n_files": len(r["files"]),
                 "n_issues": sum(len((f.get("intervals") or {}).get(k, []))
                                 for f in r["files"] for k in ("black", "freeze", "silence"))}
                for r in list_runs()]})
        m = re.fullmatch(r"/api/runs/([\w-]+)", path)
        if m:
            run = load_run(m.group(1))
            return self._json(build_report(run) if run else {"error": "not found"},
                              200 if run else 404)
        m = re.fullmatch(r"/api/runs/([\w-]+)/export", path)
        if m:
            return self._export(m.group(1))
        if path == "/api/compare":
            return self._compare(q.get("a", [""])[0], q.get("b", [""])[0])
        if path == "/api/marks":
            fid = q.get("file_id", [None])[0]
            marks = load_marks()
            if fid:
                marks = [m2 for m2 in marks if m2["file_id"] == fid]
            return self._json({"marks": marks})
        if path == "/api/video":
            fp = unquote(q.get("path", [""])[0])
            if os.path.isfile(fp):
                return self._send_file(fp)
            return self._json({"error": "not found"}, 404)
        m = re.fullmatch(r"/runs/([\w-]+)/thumbs/([\w.-]+)", path)
        if m:
            fp = os.path.normpath(os.path.join(RUNS_DIR, m.group(1), "thumbs", m.group(2)))
            if fp.startswith(RUNS_DIR):
                return self._send_file(fp)
            return self._json({"error": "forbidden"}, 403)
        return self._json({"error": "not found"}, 404)

    def do_POST(self):
        u = urlparse(self.path)
        body = self._body()
        if u.path == "/api/scan":
            d = body.get("dir", "")
            if not os.path.isdir(d):
                return self._json({"error": "目录不存在"}, 400)
            files = sorted(os.path.join(d, n) for n in os.listdir(d) if qc_core.is_video(n))
            return self._json({"files": [
                {"path": f, "name": os.path.basename(f), "size": os.path.getsize(f)}
                for f in files]})
        if u.path == "/api/runs":
            paths = body.get("files") or []
            if not paths:
                return self._json({"error": "未选择文件"}, 400)
            run = start_run(paths, body.get("params"))
            return self._json({"run_id": run["id"]})
        if u.path == "/api/marks":
            with _lock:
                marks = load_marks()
                mark = {
                    "id": uuid.uuid4().hex[:8],
                    "file_id": body["file_id"],
                    "path": body.get("path", ""),
                    "start": float(body["start"]),
                    "end": float(body["end"]),
                    "note": body.get("note", ""),
                    "created": time.strftime("%Y-%m-%d %H:%M:%S"),
                }
                marks.append(mark)
                save_marks(marks)
            return self._json({"mark": mark})
        return self._json({"error": "not found"}, 404)

    def do_DELETE(self):
        m = re.fullmatch(r"/api/marks/(\w+)", urlparse(self.path).path)
        if m:
            with _lock:
                marks = [x for x in load_marks() if x["id"] != m.group(1)]
                save_marks(marks)
            return self._json({"ok": True})
        return self._json({"error": "not found"}, 404)

    # -- 导出 / 对比 --
    def _export(self, run_id):
        run = load_run(run_id)
        if not run:
            return self._json({"error": "not found"}, 404)
        report = build_report(run)
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("report.json", json.dumps(report, ensure_ascii=False, indent=1))
            z.writestr("params.json", json.dumps(run["params"], ensure_ascii=False, indent=1))
            tdir = os.path.join(_run_dir(run_id), "thumbs")
            if os.path.isdir(tdir):
                for n in sorted(os.listdir(tdir)):
                    z.write(os.path.join(tdir, n), f"thumbs/{n}")
        data = buf.getvalue()
        self.send_response(200)
        self.send_header("Content-Type", "application/zip")
        self.send_header("Content-Disposition", f'attachment; filename="qc_{run_id}.zip"')
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _compare(self, a, b):
        ra, rb = load_run(a), load_run(b)
        if not ra or not rb:
            return self._json({"error": "run不存在"}, 404)
        fa = {f["file_id"]: f for f in ra["files"]}
        fb = {f["file_id"]: f for f in rb["files"]}
        out = []
        for fid in sorted(set(fa) & set(fb)):
            entry = {"file_id": fid, "name": fa[fid]["name"], "kinds": {}}
            for kind in ("black", "freeze", "silence"):
                ia = (fa[fid].get("intervals") or {}).get(kind, [])
                ib = (fb[fid].get("intervals") or {}).get(kind, [])
                entry["kinds"][kind] = {
                    "only_a": [x for x in ia if not any(_overlap(x, y) for y in ib)],
                    "only_b": [x for x in ib if not any(_overlap(x, y) for y in ia)],
                    "both": [x for x in ia if any(_overlap(x, y) for y in ib)],
                }
            out.append(entry)
        return self._json({"a": a, "b": b, "files": out})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8765)
    args = ap.parse_args()
    print(f"质检台已启动: http://127.0.0.1:{args.port}")
    ThreadingHTTPServer(("127.0.0.1", args.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
