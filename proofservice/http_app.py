"""HTTP 接口(标准库 http.server, 零依赖)。

路由:
    POST   /tasks                 提交校样任务(支持幂等与 HOLD 挂起)
    GET    /tasks                 列出全部任务
    GET    /tasks/<id>            查询单个任务状态
    POST   /tasks/<id>/cancel     取消任务
    GET    /tasks/<id>/result     下载校样结果文件
    POST   /tasks/<id>/race       测试专用: 同时触发取消与完成
    POST   /tasks/<id>/release    放行 HOLD 任务
    GET    /health                健康检查
"""

from __future__ import annotations

import json
import logging
import os
import re
import signal
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from .service import ProofService, ServiceError
from .store import TaskStore

logger = logging.getLogger("proofservice.http")

_TASK_ID_RE = re.compile(r"^/tasks/([0-9a-f]{32})(/(cancel|result|race|release))?$")


class ProofHTTPHandler(BaseHTTPRequestHandler):
    # 由 create_server 注入。
    service: ProofService = None  # type: ignore[assignment]

    # ---- 基础工具 ------------------------------------------------------------

    def log_message(self, fmt: str, *args: Any) -> None:
        logger.info("%s - %s", self.address_string(), fmt % args)

    def _read_json(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length") or 0)
        if length == 0:
            return {}
        raw = self.rfile.read(length)
        try:
            body = json.loads(raw.decode("utf-8"))
        except (json.JSONDecodeError, UnicodeDecodeError):
            raise ServiceError(400, "请求体不是合法的 UTF-8 JSON")
        if not isinstance(body, dict):
            raise ServiceError(400, "请求体必须是 JSON 对象")
        return body

    def _send_json(self, status: int, payload: Any) -> None:
        data = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _send_error(self, status: int, message: str) -> None:
        self._send_json(status, {"error": message})

    # ---- 路由 ----------------------------------------------------------------

    def do_GET(self) -> None:  # noqa: N802 - http.server 的方法名约定
        try:
            if self.path == "/health":
                self._send_json(200, {"status": "ok"})
                return
            if self.path == "/tasks":
                self._send_json(200, {"tasks": self.service.list_tasks()})
                return
            match = _TASK_ID_RE.match(self.path)
            if match:
                task_id, _, sub = match.groups()
                if sub is None:
                    self._send_json(200, self.service.get_task(task_id))
                    return
                if sub == "result":
                    content, path = self.service.get_result(task_id)
                    data = content.encode("utf-8")
                    filename = f"{task_id}.txt"
                    self.send_response(200)
                    self.send_header("Content-Type", "text/plain; charset=utf-8")
                    self.send_header(
                        "Content-Disposition",
                        f'attachment; filename="{filename}"',
                    )
                    self.send_header("X-Result-Path", path)
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                    return
            self._send_error(404, f"未知路径: {self.path}")
        except ServiceError as exc:
            self._send_error(exc.status, exc.message)

    def do_POST(self) -> None:  # noqa: N802
        try:
            if self.path == "/tasks":
                self._handle_submit()
                return
            match = _TASK_ID_RE.match(self.path)
            if match:
                task_id, _, sub = match.groups()
                if sub == "cancel":
                    self._send_json(200, self.service.cancel(task_id))
                    return
                if sub == "race":
                    self._send_json(
                        200, self.service.trigger_cancel_completion_race(task_id)
                    )
                    return
                if sub == "release":
                    self._send_json(200, self.service.release_hold(task_id))
                    return
            self._send_error(404, f"未知路径: {self.path}")
        except ServiceError as exc:
            self._send_error(exc.status, exc.message)

    # ---- 具体动作 -------------------------------------------------------------

    def _handle_submit(self) -> None:
        body = self._read_json()
        client_id = body.get("client_id")
        request_id = body.get("request_id")
        text = body.get("text")
        hold = bool(body.get("hold", False))

        missing = [
            name
            for name, value in (
                ("client_id", client_id),
                ("request_id", request_id),
                ("text", text),
            )
            if not isinstance(value, str) or not value.strip()
        ]
        if missing:
            raise ServiceError(400, f"缺少或非法的字段: {', '.join(missing)}")

        task, created = self.service.submit(
            client_id=client_id,
            request_id=request_id,
            text=text,
            hold=hold,
        )
        self._send_json(201 if created else 200, {"created": created, "task": task})


def create_server(
    host: str,
    port: int,
    data_dir: str,
    generation_seconds: float,
) -> tuple[ThreadingHTTPServer, ProofService]:
    store = TaskStore(data_dir)
    service = ProofService(store, generation_seconds=generation_seconds)
    service.recover()

    handler = ProofHTTPHandler
    handler.service = service
    httpd = ThreadingHTTPServer((host, port), handler)
    return httpd, service


def main() -> None:
    logging.basicConfig(
        level=os.environ.get("PROOF_LOG_LEVEL", "INFO"),
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    host = os.environ.get("PROOF_HOST", "127.0.0.1")
    port = int(os.environ.get("PROOF_PORT", "8080"))
    data_dir = os.environ.get("PROOF_DATA_DIR", os.path.join(os.getcwd(), "data"))
    generation_seconds = float(os.environ.get("PROOF_GEN_SECONDS", "1.0"))

    httpd, _ = create_server(host, port, data_dir, generation_seconds)

    # serve_forever 在主线程里跑, shutdown() 不能在同一线程直接调用,
    # 否则会自锁; 信号处理里起一个临时线程来关停。
    def handle_signal(signum: int, _frame: Any) -> None:
        logger.info("收到信号 %s, 正在关停...", signum)
        threading.Thread(target=httpd.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, handle_signal)
    signal.signal(signal.SIGINT, handle_signal)

    logger.info(
        "校样服务已启动: http://%s:%d (数据目录 %s, 模拟生成耗时 %.1fs)",
        host, port, data_dir, generation_seconds,
    )
    try:
        httpd.serve_forever()
    finally:
        httpd.server_close()
        logger.info("服务已停止")


if __name__ == "__main__":
    main()
