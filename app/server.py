"""本地 HTTP 接口层（仅依赖标准库 http.server）。

路由：
  GET  /health
  GET  /documents
  POST /documents                       创建文档
  GET  /documents/{id}                  当前完整版本
  POST /documents/{id}/revisions        提交一次修订
  GET  /documents/{id}/revisions?after=&limit=   按位置续读
  POST /documents/{id}/retention        缩短/调整历史保留期
"""

from __future__ import annotations

import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

from .store import (
    ConflictError,
    NotFoundError,
    RevisionError,
    RevisionStore,
    VersionMissingError,
)


class RevisionHandler(BaseHTTPRequestHandler):
    server_version = "RevisionLog/1.0"

    # 由 ThreadingHTTPServer 注入到 server 实例上
    @property
    def store(self) -> RevisionStore:
        return self.server.store  # type: ignore[attr-defined]

    def log_message(self, fmt, *args):  # 安静一点，测试时不刷屏
        pass

    # ---------- 工具 ----------

    def _send_json(self, status: int, payload) -> None:
        body = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            raise RevisionError("请求体必须是 JSON 对象")
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise RevisionError(f"请求体不是合法 JSON：{exc}") from exc
        if not isinstance(data, dict):
            raise RevisionError("请求体必须是 JSON 对象")
        return data

    def _send_error(self, exc: RevisionError) -> None:
        payload = getattr(exc, "payload", None) or {
            "error": exc.__class__.__name__,
            "message": str(exc),
        }
        self._send_json(exc.status, payload)

    # ---------- 路由 ----------

    def do_GET(self) -> None:
        try:
            parsed = urlparse(self.path)
            parts = [p for p in parsed.path.split("/") if p]
            query = parse_qs(parsed.query)

            if parts == ["health"]:
                self._send_json(200, {"status": "ok"})
            elif parts == ["documents"]:
                self._send_json(200, {"documents": self.store.list_documents()})
            elif len(parts) == 2 and parts[0] == "documents":
                self._send_json(200, self.store.get_document(parts[1]))
            elif len(parts) == 3 and parts[0] == "documents" and parts[2] == "revisions":
                after = int(query.get("after", ["0"])[0])
                limit = int(query.get("limit", ["20"])[0])
                self._send_json(200, self.store.read(parts[1], after, limit))
            else:
                self._send_json(404, {"error": "not_found", "message": self.path})
        except RevisionError as exc:
            self._send_error(exc)
        except (TypeError, ValueError) as exc:
            self._send_json(400, {"error": "bad_request", "message": f"查询参数不合法：{exc}"})

    def do_POST(self) -> None:
        try:
            parsed = urlparse(self.path)
            parts = [p for p in parsed.path.split("/") if p]
            body = self._read_json_body()

            if parts == ["documents"]:
                self.store.create_document(
                    body["doc_id"],
                    body.get("content", ""),
                    int(body.get("retain", 100)),
                )
                self._send_json(201, self.store.get_document(body["doc_id"]))
            elif len(parts) == 3 and parts[0] == "documents" and parts[2] == "revisions":
                revision = self.store.submit(
                    parts[1],
                    int(body["base_seq"]),
                    body["edits"],
                    body.get("author", "anonymous"),
                )
                self._send_json(201, revision)
            elif len(parts) == 3 and parts[0] == "documents" and parts[2] == "retention":
                doc = self.store.set_retention(parts[1], int(body["retain"]))
                self._send_json(200, doc)
            else:
                self._send_json(404, {"error": "not_found", "message": self.path})
        except RevisionError as exc:
            self._send_error(exc)
        except KeyError as exc:
            self._send_json(400, {"error": "bad_request", "message": f"缺少必填字段：{exc}"})
        except (TypeError, ValueError) as exc:
            self._send_json(400, {"error": "bad_request", "message": f"参数不合法：{exc}"})


def build_server(db_path: str, host: str, port: int) -> ThreadingHTTPServer:
    store = RevisionStore(db_path)
    server = ThreadingHTTPServer((host, port), RevisionHandler)
    server.store = store  # type: ignore[attr-defined]
    return server
