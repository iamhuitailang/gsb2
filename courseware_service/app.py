"""HTTP 接口层（标准库 http.server，无需第三方框架）。

路由
====
POST   /admin/seed              灌入初始段落
GET    /doc                     工作稿（含每段当前版本）
GET    /public                  当前公开版（最近一次发布的冻结快照）
POST   /proposals               提交提案（single / bilingual）
GET    /proposals[?status=...]  提案列表
GET    /proposals/{id}          提案详情（含提出时快照与实时冲突项）
POST   /proposals/{id}/approve  审批；原稿被动过则 409
POST   /proposals/{id}/reconfirm  冲突后重新对齐现稿基线
POST   /releases                发布（按 idempotency_key 幂等）
GET    /releases                发布列表
GET    /releases/{no}           取指定旧发布（冻结内容）
GET    /explain/{lang}/{seg_id} 解释某句为何公开版没变化
GET    /audit                   事件流水
GET    /healthz                 健康检查
"""

from __future__ import annotations

import json
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .errors import ServiceError
from .service import CoursewareService
from .storage import Store


class _Handler(BaseHTTPRequestHandler):
    service: CoursewareService  # 由 build_server 注入

    def log_message(self, fmt, *args):  # 演示输出保持干净
        pass

    # -- 基础收发 --------------------------------------------------------
    def _send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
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
        except (json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise ServiceError(400, "invalid_json", f"请求体不是合法 JSON: {exc}")
        if not isinstance(data, dict):
            raise ServiceError(400, "invalid_request", "请求体必须是 JSON 对象")
        return data

    def _dispatch(self, method: str) -> None:
        try:
            body = self._read_json() if method == "POST" else {}
            status, payload = self._route(method, self.path.split("?")[0], body)
            self._send_json(status, payload)
        except ServiceError as exc:
            self._send_json(exc.status, exc.to_dict())

    def do_GET(self):  # noqa: N802
        self._dispatch("GET")

    def do_POST(self):  # noqa: N802
        self._dispatch("POST")

    # -- 路由 ------------------------------------------------------------
    def _route(self, method: str, path: str, body: dict):
        svc = self.service
        if method == "GET" and path == "/healthz":
            return 200, {"ok": True}
        if method == "POST" and path == "/admin/seed":
            return 200, svc.seed(body.get("segments", []))
        if method == "GET" and path == "/doc":
            return 200, svc.get_working_doc()
        if method == "GET" and path == "/public":
            return 200, svc.get_public_doc()

        if method == "POST" and path == "/proposals":
            return 201, svc.create_proposal(body)
        if method == "GET" and path == "/proposals":
            status_filter = None
            qs = self.path.split("?")[1] if "?" in self.path else ""
            for pair in qs.split("&"):
                if pair.startswith("status="):
                    status_filter = pair.split("=", 1)[1]
            return 200, svc.list_proposals(status_filter)

        m = re.fullmatch(r"/proposals/(p\d+)/(approve|reconfirm)", path)
        if m and method == "POST":
            pid, action = m.groups()
            if action == "approve":
                return 200, svc.approve_proposal(pid, body.get("approver", "anonymous"))
            return 200, svc.reconfirm_proposal(pid, body)

        m = re.fullmatch(r"/proposals/(p\d+)", path)
        if m and method == "GET":
            return 200, svc.get_proposal(m.group(1))

        if method == "POST" and path == "/releases":
            return 200, svc.release(body)
        if method == "GET" and path == "/releases":
            return 200, svc.list_releases()
        m = re.fullmatch(r"/releases/(r\d+)", path)
        if m and method == "GET":
            return 200, svc.get_release(m.group(1))

        m = re.fullmatch(r"/explain/(zh|en)/([^/]+)", path)
        if m and method == "GET":
            return 200, svc.explain(m.group(1), m.group(2))
        if method == "GET" and path == "/audit":
            return 200, svc.get_audit()

        raise ServiceError(404, "not_found", f"没有这个接口: {method} {path}")


def build_server(host: str, port: int, data_path: str) -> ThreadingHTTPServer:
    service = CoursewareService(Store(data_path))

    class Handler(_Handler):
        pass

    Handler.service = service
    server = ThreadingHTTPServer((host, port), Handler)
    # 默认 backlog 只有 5，并行审批的瞬时连接会被拒；放大监听队列
    server.request_queue_size = 128
    server.socket.listen(server.request_queue_size)
    return server
