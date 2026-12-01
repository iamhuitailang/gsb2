"""HTTP 接口层与命令行入口。

启动：
    python3 -m esl_publish.server --db data/esl_template.db --port 8765

接口（均为 JSON，本地演示无需鉴权）：

    GET  /                         只读状态看板（静态页面）
    GET  /api/health               健康检查
    GET  /api/draft                读取当前草稿 {version, content, ...}
    PUT  /api/draft                编辑草稿，body: {base_version, content, actor?}
    GET  /api/versions             已发布版本列表（不含正文）
    GET  /api/versions/latest      全局最新发布版本（含正文）
    GET  /api/versions/{id}        读取某个不可变发布版本（含正文）
    POST /api/publish              按指定草稿版本发布，body: {draft_version, actor?, note?}
    GET  /api/stores               门店列表及各自当前指向
    POST /api/stores               注册门店，body: {store_id, name, initial_version?}
    GET  /api/stores/{id}          读取门店当前版本
    POST /api/stores/{id}/switch   切换/回退门店指针，
                                   body: {to_version, expected_version?, actor?, reason?}
    GET  /api/stores/{id}/switches 该门店的切换审计（成功与冲突都可查）
"""

from __future__ import annotations

import argparse
import json
import os
import signal
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from .template import DEFAULT_TEMPLATE, SEED_STORES
from .store import (
    BadRequest,
    DomainError,
    TemplateStore,
)

STATIC_DIR = Path(__file__).resolve().parent / "static"
MAX_BODY_BYTES = 1 << 20  # 1 MiB，演示模板远小于此


class TemplateHTTPServer(ThreadingHTTPServer):
    """把领域存储挂到 server 上，供 handler 访问。"""

    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, server_address, handler_class, store: TemplateStore):
        super().__init__(server_address, handler_class)
        self.store = store


class Handler(BaseHTTPRequestHandler):
    server_version = "EslTemplatePublisher/1.0"
    protocol_version = "HTTP/1.1"

    # ---- 基础设施 -------------------------------------------------------

    @property
    def store(self) -> TemplateStore:
        return self.server.store  # type: ignore[attr-defined]

    def log_message(self, fmt: str, *args) -> None:
        # 访问日志写到 stderr；核对脚本会把它收进 server.log
        sys.stderr.write(
            "[%s] %s\n" % (self.log_date_time_string(), fmt % args)
        )

    def _send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def _send_static(self, status: int, content_type: str, body: bytes) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return {}
        if length > MAX_BODY_BYTES:
            raise BadRequest(f"请求体超过 {MAX_BODY_BYTES} 字节上限")
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise BadRequest(f"请求体不是合法 JSON: {exc}") from exc
        if not isinstance(data, dict):
            raise BadRequest("请求体必须是 JSON 对象")
        return data

    def _serve_static_index(self) -> None:
        index_file = STATIC_DIR / "index.html"
        try:
            self._send_static(
                200, "text/html; charset=utf-8", index_file.read_bytes()
            )
        except FileNotFoundError:
            self._send_json(404, {"error": "not_found", "message": "index.html 缺失"})

    # ---- 路由入口 -------------------------------------------------------

    def do_GET(self) -> None:  # noqa: N802 (BaseHTTPRequestHandler 命名)
        self._handle("GET")

    def do_PUT(self) -> None:  # noqa: N802
        self._handle("PUT")

    def do_POST(self) -> None:  # noqa: N802
        self._handle("POST")

    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(204)
        self.send_header("Allow", "GET, PUT, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, PUT, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def _handle(self, method: str) -> None:
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/") or "/"
        query = parse_qs(parsed.query)
        try:
            self._route(method, path, query)
        except DomainError as exc:
            payload = {"error": exc.code, "message": exc.message}
            payload.update(exc.payload)
            self._send_json(exc.status, payload)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as exc:  # noqa: BLE001 - 服务不能因单个请求崩溃
            self.log_error("unhandled error on %s %s: %r", method, path, exc)
            try:
                self._send_json(
                    500, {"error": "internal_error", "message": f"{type(exc).__name__}: {exc}"}
                )
            except Exception:
                pass

    # ---- 具体路由 -------------------------------------------------------

    def _route(self, method: str, path: str, query: dict) -> None:
        if path == "/" and method == "GET":
            self._serve_static_index()
            return

        if path == "/api/health" and method == "GET":
            self._send_json(200, self.store.health())
            return

        if path == "/api/draft" and method == "GET":
            self._send_json(200, self.store.get_draft())
            return

        if path == "/api/draft" and method == "PUT":
            body = self._read_json_body()
            draft = self.store.save_draft(
                base_version=body.get("base_version"),
                content=body.get("content"),
                actor=body.get("actor"),
            )
            self._send_json(200, {"ok": True, "draft": draft})
            return

        if path == "/api/versions" and method == "GET":
            self._send_json(200, self.store.list_versions())
            return

        if path == "/api/versions/latest" and method == "GET":
            self._send_json(200, self.store.get_latest_version())
            return

        if path.startswith("/api/versions/") and method == "GET":
            version_id = path[len("/api/versions/"):]
            self._send_json(200, self.store.get_version(version_id))
            return

        if path == "/api/publish" and method == "POST":
            body = self._read_json_body()
            result = self.store.publish(
                draft_version=body.get("draft_version"),
                actor=body.get("actor"),
                note=body.get("note"),
            )
            self._send_json(201, {"ok": True, **result})
            return

        if path == "/api/stores" and method == "GET":
            self._send_json(200, self.store.list_stores())
            return

        if path == "/api/stores" and method == "POST":
            body = self._read_json_body()
            result = self.store.create_store(
                store_id=body.get("store_id"),
                name=body.get("name"),
                initial_version=body.get("initial_version"),
            )
            self._send_json(201, {"ok": True, **result})
            return

        # /api/stores/{store_id}/switch
        if method == "POST" and path.endswith("/switch"):
            store_id = path[len("/api/stores/"):-len("/switch")]
            body = self._read_json_body()
            result = self.store.switch_store(
                store_id=store_id,
                to_version=body.get("to_version"),
                expected_version=body.get("expected_version"),
                actor=body.get("actor"),
                reason=body.get("reason"),
            )
            self._send_json(200, {"ok": True, **result})
            return

        # /api/stores/{store_id}/switches
        if method == "GET" and path.endswith("/switches"):
            store_id = path[len("/api/stores/"):-len("/switches")]
            limit_raw = query.get("limit", ["100"])[0]
            self._send_json(200, self.store.list_switches(store_id, limit=limit_raw))
            return

        if path.startswith("/api/stores/") and method == "GET":
            store_id = path[len("/api/stores/"):]
            self._send_json(200, self.store.get_store(store_id))
            return

        self._send_json(404, {"error": "not_found", "message": f"无此接口: {method} {path}"})


# ---------------------------------------------------------------------------
# 命令行入口
# ---------------------------------------------------------------------------

def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python3 -m esl_publish.server",
        description="门店电子价签模板发布服务（标准库 + SQLite，零依赖）",
    )
    parser.add_argument(
        "--db",
        default=os.environ.get("ESL_DB", "data/esl_template.db"),
        help="SQLite 数据库路径（默认 data/esl_template.db，环境变量 ESL_DB）",
    )
    parser.add_argument(
        "--host",
        default=os.environ.get("ESL_HOST", "127.0.0.1"),
        help="监听地址（默认 127.0.0.1，环境变量 ESL_HOST）",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=int(os.environ.get("ESL_PORT", "8765")),
        help="监听端口（默认 8765，环境变量 ESL_PORT）",
    )
    parser.add_argument(
        "--port-file",
        default=os.environ.get("ESL_PORT_FILE"),
        help="启动后把实际监听端口写入该文件（供核对脚本使用）",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)

    store = TemplateStore(
        db_path=args.db,
        seed_template=DEFAULT_TEMPLATE,
        seed_stores=SEED_STORES,
    )
    httpd = TemplateHTTPServer((args.host, args.port), Handler, store)
    actual_port = httpd.server_address[1]

    if args.port_file:
        Path(args.port_file).write_text(str(actual_port), encoding="utf-8")

    stop_event = threading.Event()

    def _request_stop(signum, _frame):  # noqa: ANN001
        stop_event.set()

    signal.signal(signal.SIGTERM, _request_stop)
    signal.signal(signal.SIGINT, _request_stop)

    server_thread = threading.Thread(
        target=httpd.serve_forever,
        kwargs={"poll_interval": 0.2},
        name="esl-http",
        daemon=True,
    )
    server_thread.start()

    print(
        f"esl-template-publisher 已启动: http://{args.host}:{actual_port} "
        f"(db={os.path.abspath(args.db)})",
        flush=True,
    )
    print("接口说明见 README.md；Ctrl+C 或 SIGTERM 停止服务。", flush=True)

    try:
        while not stop_event.wait(timeout=0.5):
            pass
    finally:
        httpd.shutdown()
        server_thread.join(timeout=5)
        httpd.server_close()
        print("服务已停止，数据已持久化。", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
