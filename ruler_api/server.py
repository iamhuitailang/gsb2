"""本地 HTTP JSON 接口(仅用标准库)。

启动:
    python -m ruler_api [--host 127.0.0.1] [--port 8765] [--db data/rulers.db]

所有接口返回 JSON; 业务错误形如
``{"error": {"code": "...", "message": "...", "details": ...}}``。
"""

from __future__ import annotations

import argparse
import json
import sys
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from . import __version__, engine
from .errors import ApiError
from .jsonutil import dumps_json
from .store import Store

HEALTH = {
    "status": "ok",
    "service": "ruler-api",
    "version": __version__,
}


class ApiServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, handler, store: Store):
        super().__init__(address, handler)
        self.store = store


class Handler(BaseHTTPRequestHandler):
    server_version = f"RulerAPI/{__version__}"
    protocol_version = "HTTP/1.1"

    # 静音默认访问日志, 用自己的简洁格式
    def log_message(self, fmt: str, *args) -> None:  # noqa: A003
        sys.stderr.write(f"[ruler-api] {self.address_string()} {fmt % args}\n")

    # ---- 基础收发 ------------------------------------------------------

    def _send_json(self, status: int, payload: object) -> None:
        data = dumps_json(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _read_body(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        if not raw:
            return {}
        try:
            body = json.loads(raw.decode("utf-8"))
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise ApiError(400, "bad_json", f"请求体不是合法 JSON: {exc}") from exc
        if not isinstance(body, dict):
            raise ApiError(400, "bad_request", "请求体必须是 JSON 对象")
        return body

    @staticmethod
    def _query() -> dict[str, list[str]]:
        return parse_qs(urlparse(self.path).query, keep_blank_values=True)

    @staticmethod
    def _param(q: dict[str, list[str]], name: str, required: bool = False) -> str | None:
        values = q.get(name)
        if not values or values[0] == "":
            if required:
                raise ApiError(400, "missing_param", f"缺少查询参数: {name}")
            return None
        return values[0]

    def _date_param(self, q: dict[str, list[str]], name: str, required: bool = False):
        value = self._param(q, name, required)
        if value is None:
            return None
        try:
            return engine.parse_date(value, name)
        except engine.DomainError as exc:
            raise ApiError(400, "bad_request", str(exc)) from exc

    def _decimal_param(self, q: dict[str, list[str]], name: str):
        value = self._param(q, name)
        if value is None:
            return None
        try:
            return engine.parse_decimal(value, name)
        except engine.DomainError as exc:
            raise ApiError(400, "bad_request", str(exc)) from exc

    @property
    def store(self) -> Store:
        return self.server.store  # type: ignore[attr-defined]

    # ---- 入口 ----------------------------------------------------------

    def do_GET(self) -> None:  # noqa: N802
        self._dispatch("GET")

    def do_POST(self) -> None:  # noqa: N802
        self._dispatch("POST")

    def _dispatch(self, method: str) -> None:
        parsed = urlparse(self.path)
        parts = [p for p in parsed.path.split("/") if p]
        q = parse_qs(parsed.query, keep_blank_values=True)
        try:
            body = self._read_body() if method == "POST" else {}
            self._route(method, parts, q, body)
        except ApiError as exc:
            self._send_json(exc.status, {"error": exc.to_payload()})
        except engine.DomainError as exc:
            self._send_json(400, {"error": {"code": "bad_request", "message": str(exc)}})
        except BrokenPipeError:
            return
        except Exception as exc:  # noqa: BLE001
            traceback.print_exc()
            self._send_json(
                500,
                {"error": {"code": "internal_error", "message": f"服务器内部错误: {exc}"}},
            )

    # ---- 路由 ----------------------------------------------------------

    def _route(self, method: str, parts: list[str], q: dict[str, list[str]], body: dict) -> None:
        # /api/health
        if parts == ["api", "health"] and method == "GET":
            self._send_json(200, HEALTH)
            return

        # /api/rulers
        if parts == ["api", "rulers"]:
            if method == "GET":
                self._send_json(200, {"rulers": self.store.list_rulers()})
            elif method == "POST":
                ruler = self.store.create_ruler(body.get("id"), body.get("name"))
                self._send_json(201, {"ruler": ruler})
            else:
                self._method_not_allowed()
            return

        # /api/rulers/{rid}
        if len(parts) == 3 and parts[0] == "api" and parts[1] == "rulers":
            rid = parts[2]
            if method == "GET":
                ruler = self.store.get_ruler(rid)
                ruler["segments"] = self.store.list_segments(rid)
                self._send_json(200, {"ruler": ruler})
            else:
                self._method_not_allowed()
            return

        # /api/rulers/{rid}/segments  (直接追加单条刻度)
        if len(parts) == 4 and parts[0] == "api" and parts[1] == "rulers" and parts[3] == "segments":
            rid = parts[2]
            if method == "POST":
                result = self.store.append_segment(rid, body)
                self._send_json(201, result)
            else:
                self._method_not_allowed()
            return

        # /api/rulers/{rid}/timeline
        if len(parts) == 4 and parts[0] == "api" and parts[1] == "rulers" and parts[3] == "timeline":
            if method == "GET":
                known_on = self._date_param(q, "known_on")
                self._send_json(200, self.store.timeline(parts[2], known_on))
            else:
                self._method_not_allowed()
            return

        # /api/rulers/{rid}/resolve
        if len(parts) == 4 and parts[0] == "api" and parts[1] == "rulers" and parts[3] == "resolve":
            if method == "GET":
                measured = self._date_param(q, "measured_on", required=True)
                known_on = self._date_param(q, "known_on")
                raw = self._decimal_param(q, "raw_value")
                self._send_json(200, self.store.resolve(parts[2], measured, known_on, raw))
            else:
                self._method_not_allowed()
            return

        # /api/rulers/{rid}/corrections/preview
        if (
            len(parts) == 5
            and parts[0] == "api"
            and parts[1] == "rulers"
            and parts[3] == "corrections"
            and parts[4] == "preview"
        ):
            if method == "POST":
                preview = self.store.preview_corrections(
                    parts[2], body.get("items"), body.get("base_version")
                )
                self._send_json(200, {"preview": preview})
            else:
                self._method_not_allowed()
            return

        # /api/rulers/{rid}/correction-batches
        if len(parts) == 4 and parts[0] == "api" and parts[1] == "rulers" and parts[3] == "correction-batches":
            rid = parts[2]
            if method == "POST":
                batch = self.store.create_batch(rid, body.get("items"), body.get("base_version"))
                self._send_json(201, {"batch": batch})
            else:
                self._method_not_allowed()
            return

        # /api/correction-batches
        if parts == ["api", "correction-batches"]:
            if method == "GET":
                ruler_id = self._param(q, "ruler_id")
                self._send_json(200, {"batches": self.store.list_batches(ruler_id)})
            else:
                self._method_not_allowed()
            return

        # /api/correction-batches/{bid}
        if len(parts) == 3 and parts[0] == "api" and parts[1] == "correction-batches":
            if method == "GET":
                self._send_json(200, {"batch": self.store.get_batch(parts[2])})
            else:
                self._method_not_allowed()
            return

        # /api/correction-batches/{bid}/confirm | /cancel
        if len(parts) == 4 and parts[0] == "api" and parts[1] == "correction-batches":
            bid, action = parts[2], parts[3]
            if method != "POST":
                self._method_not_allowed()
                return
            if action == "confirm":
                result = self.store.confirm_batch(bid)
                self._send_json(200, result)
            elif action == "cancel":
                self._send_json(200, {"batch": self.store.cancel_batch(bid)})
            else:
                raise ApiError(404, "not_found", f"未知批次操作: {action}")
            return

        # /api/readings
        if parts == ["api", "readings"]:
            if method == "GET":
                ruler_id = self._param(q, "ruler_id")
                self._send_json(200, {"readings": self.store.list_readings(ruler_id)})
            elif method == "POST":
                reading = self.store.create_reading(
                    body.get("ruler_id"),
                    body.get("raw_value"),
                    body.get("measured_on"),
                    body.get("recorded_on"),
                    body.get("note"),
                )
                self._send_json(201, {"reading": reading})
            else:
                self._method_not_allowed()
            return

        # /api/readings/{rid}
        if len(parts) == 3 and parts[0] == "api" and parts[1] == "readings":
            if method == "GET":
                known_on = self._date_param(q, "known_on")
                self._send_json(200, {"reading": self.store.get_reading(parts[2], known_on)})
            else:
                self._method_not_allowed()
            return

        # /api/readings/{rid}/interpretation
        if len(parts) == 4 and parts[0] == "api" and parts[1] == "readings" and parts[3] == "interpretation":
            if method == "GET":
                known_on = self._date_param(q, "known_on")
                reading = self.store.get_reading(parts[2], known_on)
                self._send_json(
                    200,
                    {
                        "reading_id": reading["id"],
                        "measured_on": reading["measured_on"].isoformat(),
                        "known_on": reading["as_of"],
                        "interpretation": reading["interpretation"],
                    },
                )
            else:
                self._method_not_allowed()
            return

        # /api/readings/{rid}/documents
        if len(parts) == 4 and parts[0] == "api" and parts[1] == "readings" and parts[3] == "documents":
            if method == "POST":
                doc = self.store.issue_document(
                    parts[2], body.get("issued_on"), body.get("reissue_of")
                )
                self._send_json(201, {"document": doc})
            else:
                self._method_not_allowed()
            return

        # /api/documents
        if parts == ["api", "documents"]:
            if method == "GET":
                reading_id = self._param(q, "reading_id")
                self._send_json(200, {"documents": self.store.list_documents(reading_id)})
            else:
                self._method_not_allowed()
            return

        # /api/documents/{doc_no}
        if len(parts) == 3 and parts[0] == "api" and parts[1] == "documents":
            if method == "GET":
                self._send_json(200, {"document": self.store.get_document(parts[2])})
            else:
                self._method_not_allowed()
            return

        raise ApiError(404, "not_found", f"未知接口: {self.path}")

    def _method_not_allowed(self) -> None:
        raise ApiError(405, "method_not_allowed", f"该路径不支持 {self.command} 方法")


def build_server(host: str, port: int, db_path: str) -> ApiServer:
    store = Store(db_path)
    return ApiServer((host, port), Handler, store)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="虚拟标尺刻度核对本地接口")
    parser.add_argument("--host", default="127.0.0.1", help="监听地址(默认 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8765, help="监听端口(默认 8765)")
    parser.add_argument(
        "--db",
        default="data/rulers.db",
        help="SQLite 数据库路径(默认 data/rulers.db, 可用 RULER_DB 覆盖)",
    )
    args = parser.parse_args(argv)

    import os

    db_path = os.environ.get("RULER_DB", args.db)
    port = int(os.environ.get("RULER_PORT", args.port))
    server = build_server(args.host, port, db_path)
    print(
        f"ruler-api {__version__} listening on http://{args.host}:{port}  db={db_path}",
        flush=True,
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nshutting down...", flush=True)
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
