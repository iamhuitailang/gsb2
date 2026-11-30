"""本地 HTTP 服务，全部接口基于标准库，无需安装依赖。

写接口都要求带 request_id 做幂等键。错误统一返回：
    {"error": {"code": ..., "message": ...}}
"""

from __future__ import annotations

import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .audit import build_audit_report
from .eventstore import EventStore
from .service import COUNTERS, HandoffError, HandoffService


class HandoffHandler(BaseHTTPRequestHandler):
    server_version = "VoucherHandoff/1.0"

    # 由 main() 注入
    service: HandoffService = None  # type: ignore[assignment]

    def _send_json(self, status: int, body: dict | list):
        data = json.dumps(body, ensure_ascii=False, indent=2).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _read_body(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        if length == 0:
            raise HandoffError(400, "请求体为空，需要 JSON")
        raw = self.rfile.read(length)
        try:
            body = json.loads(raw.decode("utf-8"))
        except json.JSONDecodeError as exc:
            raise HandoffError(400, f"JSON 解析失败: {exc}") from exc
        if not isinstance(body, dict):
            raise HandoffError(400, "请求体必须是 JSON 对象")
        return body

    def do_GET(self):
        try:
            path = self.path.rstrip("/") or "/"
            service = self.server.service  # type: ignore[attr-defined]

            if path == "/counters":
                return self._send_json(200, {"counters": COUNTERS})
            if path == "/vouchers":
                return self._send_json(200, {"vouchers": service.list_vouchers()})
            if path.startswith("/vouchers/"):
                voucher_id = path.split("/", 2)[2]
                return self._send_json(200, service.get_voucher(voucher_id))
            if path == "/pending":
                return self._send_json(200, {"pending": service.list_pending()})
            if path == "/handoffs":
                return self._send_json(200, {"handoffs": service.list_handoffs()})
            if path.startswith("/handoffs/"):
                handoff_id = path.split("/", 2)[2]
                return self._send_json(200, service.get_handoff(handoff_id))
            if path == "/events":
                return self._send_json(200, {"events": service.list_events()})
            if path == "/audit":
                events = service.list_events()
                live = {
                    "vouchers": {
                        vid: dict(v) for vid, v in service.vouchers.items()
                    },
                    "pending": {
                        vid: p.as_dict() for vid, p in service.pending.items()
                    },
                }
                return self._send_json(200, build_audit_report(events, live))
            raise HandoffError(404, f"没有这个接口: {self.path}")
        except HandoffError as exc:
            self._send_json(exc.code, {"error": {"code": exc.code, "message": exc.message}})
        except Exception as exc:  # pragma: no cover - 兜底
            self._send_json(500, {"error": {"code": 500, "message": str(exc)}})

    def do_POST(self):
        try:
            path = self.path.rstrip("/") or "/"
            service = self.server.service  # type: ignore[attr-defined]
            body = self._read_body()

            if path == "/handoffs/send":
                return self._send_json(201, service.send(body))
            if path == "/handoffs/confirm":
                return self._send_json(200, service.confirm(body))
            if path == "/handoffs/withdraw":
                return self._send_json(200, service.withdraw(body))
            raise HandoffError(404, f"没有这个接口: {self.path}")
        except HandoffError as exc:
            self._send_json(exc.code, {"error": {"code": exc.code, "message": exc.message}})
        except Exception as exc:  # pragma: no cover - 兜底
            self._send_json(500, {"error": {"code": 500, "message": str(exc)}})

    def log_message(self, fmt, *args):  # 安静一点，演示脚本自己打印结果
        pass


def create_server(host: str, port: int, event_log: str) -> ThreadingHTTPServer:
    store = EventStore(event_log)
    service = HandoffService(store)
    httpd = ThreadingHTTPServer((host, port), HandoffHandler)
    httpd.service = service  # type: ignore[attr-defined]
    return httpd
