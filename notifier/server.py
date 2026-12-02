"""本地 HTTP 接口(仅标准库), 便于用 curl 等方式调用调度服务。

路由::

    POST   /templates                     保存(新建/更新)模板
    GET    /templates/<id>                查询模板
    POST   /notifications                 按模板排一条通知
    GET    /notifications                 查询队列
    GET    /notifications/<id>            查询单条通知
    POST   /notifications/<id>/reschedule 延后通知
    POST   /tick                          触发一轮到点执行
    GET    /deliveries                    查询送达记录
    GET    /deliveries/<notif_id>         查询单条送达记录
    GET    /health                        健康检查(含崩溃恢复结果)

时间字段一律为 epoch 秒(浮点)。
"""

from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

from .clock import Clock
from .service import (
    JobAlreadyStarted,
    InvalidSchedule,
    MissingPlaceholders,
    NotificationNotFound,
    NotificationService,
    ServiceError,
    TemplateNotFound,
)
from .store import FileStore

_ERROR_STATUS = {
    TemplateNotFound: 404,
    NotificationNotFound: 404,
    MissingPlaceholders: 400,
    JobAlreadyStarted: 409,
    InvalidSchedule: 400,
}


def create_handler(service: NotificationService) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        server_version = "LocalNotifier/1.0"

        def log_message(self, fmt: str, *args: object) -> None:  # 安静一点
            return

        def _send_json(self, status: int, payload: object) -> None:
            body = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _read_json(self) -> dict:
            length = int(self.headers.get("Content-Length") or 0)
            if length == 0:
                return {}
            raw = self.rfile.read(length)
            try:
                data = json.loads(raw.decode("utf-8"))
            except json.JSONDecodeError as exc:
                raise InvalidSchedule(f"请求体不是合法 JSON: {exc}") from exc
            if not isinstance(data, dict):
                raise InvalidSchedule("请求体必须是 JSON 对象")
            return data

        def _handle(self, method: str, parts: list[str], query: dict) -> None:
            body = self._read_json() if method == "POST" else {}

            if method == "GET" and parts == ["health"]:
                self._send_json(200, {"ok": True, "recovered_ids": service.recovered_ids})
                return

            if method == "POST" and parts == ["templates"]:
                self._require(body, ["id", "title", "body"])
                self._send_json(
                    200,
                    service.save_template(
                        template_id=body["id"],
                        title=body["title"],
                        body=body["body"],
                        required_placeholders=body.get("required_placeholders"),
                    ),
                )
                return

            if method == "GET" and len(parts) == 2 and parts[0] == "templates":
                self._send_json(200, service.get_template(parts[1]))
                return

            if method == "POST" and parts == ["notifications"]:
                self._require(body, ["template_id", "scheduled_at", "recipient"])
                self._send_json(
                    200,
                    service.enqueue(
                        template_id=body["template_id"],
                        scheduled_at=float(body["scheduled_at"]),
                        recipient=body["recipient"],
                        values=body.get("values", {}),
                    ),
                )
                return

            if method == "GET" and parts == ["notifications"]:
                self._send_json(200, service.list_queue())
                return

            if method == "GET" and len(parts) == 2 and parts[0] == "notifications":
                self._send_json(200, service.get_notification(parts[1]))
                return

            if (
                method == "POST"
                and len(parts) == 3
                and parts[0] == "notifications"
                and parts[2] == "reschedule"
            ):
                self._require(body, ["scheduled_at"])
                self._send_json(
                    200,
                    service.reschedule(parts[1], float(body["scheduled_at"])),
                )
                return

            if method == "POST" and parts == ["tick"]:
                self._send_json(200, {"delivered": service.tick()})
                return

            if method == "GET" and parts == ["deliveries"]:
                self._send_json(200, service.list_deliveries())
                return

            if method == "GET" and len(parts) == 2 and parts[0] == "deliveries":
                self._send_json(200, service.get_delivery(parts[1]))
                return

            self._send_json(404, {"error": f"no route: {method} {'/'.join(parts)}"})

        @staticmethod
        def _require(body: dict, keys: list[str]) -> None:
            missing = [k for k in keys if k not in body]
            if missing:
                raise InvalidSchedule(f"缺少字段: {', '.join(missing)}")

        def _dispatch(self, method: str) -> None:
            parsed = urlsplit(self.path)
            parts = [p for p in parsed.path.split("/") if p]
            try:
                self._handle(method, parts, {})
            except ServiceError as exc:
                self._send_json(_ERROR_STATUS.get(type(exc), 400), {"error": str(exc)})
            except (TypeError, ValueError) as exc:
                self._send_json(400, {"error": str(exc)})

        def do_GET(self) -> None:
            self._dispatch("GET")

        def do_POST(self) -> None:
            self._dispatch("POST")

    return Handler


def build_server(data_dir: str, host: str = "127.0.0.1", port: int = 8080) -> ThreadingHTTPServer:
    store = FileStore(data_dir)
    service = NotificationService(store, Clock())
    httpd = ThreadingHTTPServer((host, port), create_handler(service))
    httpd.notification_service = service  # 暴露给测试/调用方
    return httpd


def serve_in_background(data_dir: str, host: str = "127.0.0.1", port: int = 8080) -> ThreadingHTTPServer:
    httpd = build_server(data_dir, host, port)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd


def main() -> None:
    import argparse

    parser = argparse.ArgumentParser(description="本地通知调度服务")
    parser.add_argument("--data-dir", default="./data", help="文件存储目录")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8080)
    args = parser.parse_args()

    httpd = build_server(args.data_dir, args.host, args.port)
    print(f"本地通知调度服务已启动: http://{args.host}:{args.port}  数据目录: {args.data_dir}")
    print("启动恢复的通知 ID:", httpd.notification_service.recovered_ids)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        httpd.shutdown()


if __name__ == "__main__":
    main()
