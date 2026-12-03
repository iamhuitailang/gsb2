"""本机 HTTP JSON 接口（仅用标准库）。

启动：``python3 -m film.cli serve --port 8765``
控制台：浏览器打开 http://127.0.0.1:8765/

所有查询接口都接受 ``?batch=B1|B2|head``（默认 head），旧批注索引用户
用 ``batch=B1`` 即可取回 1987 公布版当时对应的帧与首选。
"""

from __future__ import annotations

import json
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

from .service import FilmService
from .state import ConflictError, DomainError, NotFoundError

WEB_INDEX = Path(__file__).resolve().parent / "web" / "index.html"


def make_handler(service: FilmService) -> type[BaseHTTPRequestHandler]:
    class FilmHandler(BaseHTTPRequestHandler):
        server_version = "FilmIndex/1.0"
        protocol_version = "HTTP/1.1"

        # 静默默认访问日志，改为按需打印一行简洁日志。
        def log_message(self, fmt: str, *args: Any) -> None:  # noqa: A003
            pass

        # ------------------------------------------------------------- helpers
        def _send_json(self, payload: Any, status: int = 200) -> None:
            body = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _send_html(self, html: str, status: int = 200) -> None:
            body = html.encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _read_json_body(self) -> dict[str, Any]:
            length = int(self.headers.get("Content-Length", 0) or 0)
            if length <= 0:
                return {}
            if length > 1_000_000:
                raise DomainError("请求体过大（上限 1MB）")
            raw = self.rfile.read(length)
            try:
                data = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                raise DomainError(f"请求体不是合法 JSON：{exc}")
            if not isinstance(data, dict):
                raise DomainError("请求体必须是 JSON 对象")
            return data

        def _query(self) -> dict[str, str]:
            qs = parse_qs(urlparse(self.path).query)
            return {k: v[0] for k, v in qs.items()}

        def _handle_error(self, exc: Exception) -> None:
            if isinstance(exc, ConflictError):
                self._send_json(
                    {
                        "ok": False,
                        "error": "conflict",
                        "message": str(exc),
                        "conflict": exc.report,
                    },
                    409,
                )
            elif isinstance(exc, NotFoundError):
                self._send_json({"ok": False, "error": "not_found", "message": str(exc)}, 404)
            elif isinstance(exc, DomainError):
                self._send_json({"ok": False, "error": "bad_request", "message": str(exc)}, 400)
            else:  # pragma: no cover - 兜底，避免连接挂起
                self._send_json(
                    {"ok": False, "error": "internal", "message": f"服务内部错误：{exc}"}, 500
                )
                raise

        # --------------------------------------------------------------- GET
        def do_GET(self) -> None:  # noqa: N802
            try:
                path = urlparse(self.path).path
                q = self._query()
                batch = q.get("batch", "head")

                if path == "/" or path == "/index.html":
                    if WEB_INDEX.exists():
                        self._send_html(WEB_INDEX.read_text(encoding="utf-8"))
                    else:
                        self._send_html("<h1>film-index</h1><p>控制台页面缺失。</p>")
                    return

                if path == "/api/health":
                    self._send_json({"ok": True, **service.health()})
                    return

                if path == "/api/books":
                    self._send_json({"books": service.list_books()})
                    return

                m = re.fullmatch(r"/api/books/([^/]+)", path)
                if m:
                    book_id = m.group(1)
                    st = service.state_for(batch)
                    books = [b for b in st["books"] if b["book_id"] == book_id]
                    if not books:
                        raise NotFoundError(f"册号不存在：{book_id}")
                    self._send_json({"book": books[0], "batch": batch})
                    return

                m = re.fullmatch(r"/api/books/([^/]+)/pages/(-?\d+)", path)
                if m:
                    self._send_json(service.page_lookup(m.group(1), int(m.group(2)), batch))
                    return

                if path == "/api/reels":
                    self._send_json({"reels": service.list_reels(batch)})
                    return

                m = re.fullmatch(r"/api/reels/([^/]+)", path)
                if m:
                    reels = service.list_reels(batch)
                    reel = next((r for r in reels if r["reel_id"] == m.group(1)), None)
                    if reel is None:
                        raise NotFoundError(f"卷号不存在：{m.group(1)}")
                    self._send_json({"reel": reel, "batch": batch})
                    return

                m = re.fullmatch(r"/api/reels/([^/]+)/frames/(-?\d+)", path)
                if m:
                    self._send_json(service.frame_lookup(m.group(1), int(m.group(2)), batch))
                    return

                # 友好别名：/api/frame?reel=R1&frame=9&batch=B1
                if path == "/api/frame":
                    if "reel" not in q or "frame" not in q:
                        raise DomainError("需要查询参数 reel 与 frame，例如 /api/frame?reel=R1&frame=9")
                    self._send_json(service.frame_lookup(q["reel"], int(q["frame"]), batch))
                    return

                if path == "/api/missing":
                    self._send_json(service.missing_list(batch))
                    return

                if path == "/api/batches":
                    self._send_json({"batches": service.list_batches()})
                    return

                if path == "/api/batches/head":
                    self._send_json({"batch": service.batch_info("head")})
                    return

                m = re.fullmatch(r"/api/batches/([^/]+)", path)
                if m:
                    self._send_json({"batch": service.batch_info(m.group(1))})
                    return

                if path == "/api/corrections":
                    self._send_json({"corrections": service.list_corrections()})
                    return

                m = re.fullmatch(r"/api/corrections/([^/]+)", path)
                if m:
                    self._send_json({"correction": service.get_correction(m.group(1))})
                    return

                if path == "/api/conflicts":
                    self._send_json({"conflicts": service.list_conflicts()})
                    return

                if path == "/api/events":
                    self._send_json({"events": service.list_events(int(q.get("limit", "100")))})
                    return

                self._send_json({"ok": False, "error": "not_found", "message": f"无此路由：{path}"}, 404)
            except Exception as exc:  # noqa: BLE001
                self._handle_error(exc)

        # -------------------------------------------------------------- POST
        def do_POST(self) -> None:  # noqa: N802
            try:
                path = urlparse(self.path).path
                data = self._read_json_body()

                if path == "/api/corrections":
                    corr = service.create_correction(
                        submitter=data.get("submitter", ""),
                        title=data.get("title", ""),
                        ops=data.get("ops", []),
                        base_batch_id=data.get("base_batch_id"),
                    )
                    self._send_json({"ok": True, "correction": corr}, 201)
                    return

                m = re.fullmatch(r"/api/corrections/([^/]+)/preview", path)
                if m:
                    result = service.preview_correction(
                        m.group(1), base_batch_id=data.get("base_batch_id")
                    )
                    self._send_json({"ok": True, **result})
                    return

                m = re.fullmatch(r"/api/corrections/([^/]+)/confirm", path)
                if m:
                    result = service.confirm_correction(m.group(1))
                    status = 200 if result.get("idempotent") else 201
                    self._send_json({"ok": True, **result}, status)
                    return

                self._send_json({"ok": False, "error": "not_found", "message": f"无此路由：{path}"}, 404)
            except Exception as exc:  # noqa: BLE001
                self._handle_error(exc)

    return FilmHandler


def create_server(
    service: FilmService, host: str = "127.0.0.1", port: int = 8765
) -> ThreadingHTTPServer:
    handler = make_handler(service)
    return ThreadingHTTPServer((host, port), handler)


def serve(service: FilmService, host: str = "127.0.0.1", port: int = 8765) -> None:
    httpd = create_server(service, host, port)
    actual_port = httpd.server_address[1]
    print(f"FILM_READY http://{host}:{actual_port}  （本机查询接口，Ctrl+C 停止）", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()
