"""本地记录服务的 HTTP 层: 标准库 http.server, 无第三方依赖。

启动::

    python3 -m app.server --port 8765 --db app/data.sqlite3

并发约定
--------
* 读接口直接访问只读连接。
* 写接口由 ``Store`` 内部用 ``BEGIN IMMEDIATE`` 串行化, 因此两个人同时补录/确认
  也是"一个先提交, 另一个看到它的结果后再判定", 不存在丢失更新。
* 确认以"同一刻只有一条确认链有效"为准, 后到的竞争补录会被驳回。
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import threading
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from .store import Store, StoreError

STATIC_DIR = Path(__file__).parent / "static"

ROUTES: list[tuple[str, re.Pattern[str], str]] = [
    ("GET", re.compile(r"^/api/health$"), "health"),
    ("GET", re.compile(r"^/api/samples$"), "list_samples"),
    ("GET", re.compile(r"^/api/samples/(?P<code>[^/]+)/public$"), "sample_public"),
    ("GET", re.compile(r"^/api/samples/(?P<code>[^/]+)/full$"), "sample_full"),
    ("POST", re.compile(r"^/api/samples/(?P<code>[^/]+)/originals$"), "add_original"),
    ("POST", re.compile(r"^/api/samples/(?P<code>[^/]+)/supplements$"), "propose"),
    ("POST", re.compile(r"^/api/samples/(?P<code>[^/]+)/seal$"), "seal"),
    ("GET", re.compile(r"^/api/records/(?P<rid>\d+)$"), "record"),
    ("POST", re.compile(r"^/api/records/(?P<rid>\d+)/confirm$"), "confirm"),
    ("POST", re.compile(r"^/api/records/(?P<rid>\d+)/withdraw$"), "withdraw"),
    ("POST", re.compile(r"^/api/admin/reset$"), "reset"),
]


class Api:
    def __init__(self, store: Store):
        self.store = store
        self.lock = threading.Lock()

    # 每个处理器签名统一为 (payload: dict, **path_params) -> (status, body)
    def health(self, payload: dict[str, Any], **_: Any) -> tuple[int, Any]:
        return 200, {"ok": True}

    def list_samples(self, payload: dict[str, Any], **_: Any) -> tuple[int, Any]:
        return 200, {"samples": self.store.list_samples()}

    def sample_public(self, payload: dict[str, Any], code: str) -> tuple[int, Any]:
        return 200, self.store.get_sample_public(code)

    def sample_full(self, payload: dict[str, Any], code: str) -> tuple[int, Any]:
        return 200, self.store.get_sample_full(code)

    def add_original(self, payload: dict[str, Any], code: str) -> tuple[int, Any]:
        value = _require_number(payload, "value_g")
        measured_at = _require_str(payload, "measured_at")
        operator = _require_str(payload, "operator")
        return 201, self.store.add_original(
            code, value, measured_at, operator, str(payload.get("note", "")))

    def propose(self, payload: dict[str, Any], code: str) -> tuple[int, Any]:
        value = _require_number(payload, "value_g")
        measured_at = _require_str(payload, "measured_at")
        operator = _require_str(payload, "operator")
        reason = _require_str(payload, "reason")
        try:
            orig_record_id = int(payload["revises_record_id"])
        except (KeyError, TypeError, ValueError):
            raise StoreError("REVISES_REQUIRED",
                             "补录必须用 revises_record_id 指明要修订的记录", 400)
        return 201, self.store.propose(
            code, orig_record_id, value, measured_at, reason, operator,
            request_id=_opt_str(payload.get("request_id")),
            note=str(payload.get("note", "")),
        )

    def seal(self, payload: dict[str, Any], code: str) -> tuple[int, Any]:
        return 200, self.store.seal(code)

    def record(self, payload: dict[str, Any], rid: str) -> tuple[int, Any]:
        return 200, self.store.get_record(int(rid))

    def confirm(self, payload: dict[str, Any], rid: str) -> tuple[int, Any]:
        operator = _opt_str(payload.get("operator")) or ""
        request_id = _opt_str(payload.get("request_id"))
        try:
            body = self.store.confirm(int(rid), operator, request_id)
        except StoreError as exc:
            if request_id:
                exc.detail.setdefault("request_id", request_id)
            raise
        return (200 if body.get("duplicate") else 201), body

    def withdraw(self, payload: dict[str, Any], rid: str) -> tuple[int, Any]:
        return 200, self.store.withdraw(
            int(rid), _opt_str(payload.get("operator")) or "",
            str(payload.get("note", "")))

    def reset(self, payload: dict[str, Any], **_: Any) -> tuple[int, Any]:
        with self.lock:
            self.store.reseed()
        return 200, {"ok": True, "samples": self.store.list_samples()}


def _require_number(payload: dict[str, Any], key: str) -> float:
    try:
        return float(payload[key])
    except (KeyError, TypeError, ValueError):
        raise StoreError("INVALID_VALUE", f"{key} 必须是数字", 400)


def _require_str(payload: dict[str, Any], key: str) -> str:
    value = payload.get(key)
    if not isinstance(value, str) or not value.strip():
        raise StoreError("INVALID_FIELD", f"{key} 必须是非空字符串", 400)
    return value.strip()


def _opt_str(value: Any) -> str | None:
    if value is None:
        return None
    value = str(value).strip()
    return value or None


class Handler(BaseHTTPRequestHandler):
    server_version = "WeighLedger/1.0"

    def log_message(self, fmt: str, *args: Any) -> None:
        # 默认安静; 设 WEIGH_HTTP_LOG=1 可打开逐请求日志。
        if os.environ.get("WEIGH_HTTP_LOG"):
            sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    @property
    def api(self) -> "Api":
        # 从 server 实例取, 避免多个服务实例共享类属性。
        return self.server.api  # type: ignore[attr-defined]

    # -- 分发 -----------------------------------------------------------
    def do_GET(self) -> None:
        self._dispatch("GET")

    def do_POST(self) -> None:
        self._dispatch("POST")

    def _dispatch(self, method: str) -> None:
        path = self.path.split("?", 1)[0]
        if not path.startswith("/api/"):
            self._serve_static(path)
            return
        for route_method, pattern, handler_name in ROUTES:
            match = pattern.match(path)
            if not match:
                continue
            if route_method != method:
                self._json(405, {"error": "METHOD_NOT_ALLOWED", "message": "方法不允许"})
                return
            try:
                payload = self._read_json() if method == "POST" else {}
                status, body = getattr(self.api, handler_name)(payload, **match.groupdict())
            except StoreError as exc:
                self._json(exc.http_status, exc.to_dict())
                return
            except Exception as exc:  # pragma: no cover - 兜底, 避免连接悬挂
                self._json(500, {"error": "INTERNAL", "message": str(exc)})
                return
            self._json(status, body)
            return
        self._json(404, {"error": "NOT_FOUND", "message": "路径不存在"})

    def _read_json(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b""
        if not raw:
            return {}
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise StoreError("INVALID_JSON", "请求体不是合法 JSON", 400)
        if not isinstance(data, dict):
            raise StoreError("INVALID_JSON", "请求体必须是 JSON 对象", 400)
        return data

    def _json(self, status: int, body: Any) -> None:
        data = json.dumps(body, ensure_ascii=False, indent=2).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _serve_static(self, path: str) -> None:
        target = "index.html" if path in ("/", "") else path.lstrip("/")
        if ".." in Path(target).parts:
            self._json(404, {"error": "NOT_FOUND", "message": "路径不存在"})
            return
        file_path = (STATIC_DIR / target).resolve()
        if STATIC_DIR.resolve() not in file_path.parents and file_path != STATIC_DIR.resolve():
            self._json(404, {"error": "NOT_FOUND", "message": "路径不存在"})
            return
        if not file_path.is_file():
            self._json(404, {"error": "NOT_FOUND", "message": "路径不存在"})
            return
        content_types = {".html": "text/html; charset=utf-8",
                         ".css": "text/css; charset=utf-8",
                         ".js": "text/javascript; charset=utf-8"}
        data = file_path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", content_types.get(file_path.suffix, "application/octet-stream"))
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address: tuple[str, int], api: Api):
        self.api = api
        super().__init__(address, Handler)


def make_server(host: str, port: int, db_path: str) -> Server:
    store = Store(db_path)
    store.ensure_seeded()
    return Server((host, port), Api(store))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="小样复称补录记录服务")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--db", default=str(Path(__file__).parent / "data.sqlite3"))
    args = parser.parse_args(argv)

    server = make_server(args.host, args.port, args.db)
    host, port = server.server_address[:2]
    print(f"小样复称补录记录服务已启动: http://{host}:{port}")
    print(f"数据库: {Path(args.db).resolve()}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n收到 Ctrl-C, 正在退出")
    finally:
        server.server_close()
        server.api.store.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
