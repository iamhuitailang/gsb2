"""HTTP 接口层，仅用标准库 http.server。

每个请求新建一个 SQLite 连接，配合 WAL + BEGIN IMMEDIATE，
两个并发更正会在数据库层面串行化，再由版本号判定谁冲突。
"""
from __future__ import annotations

import json
import sqlite3
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

from . import service
from .db import connect, init_schema
from .seed import reset_bracket


class ApiHandler(BaseHTTPRequestHandler):
    db_path: str = ""  # 由 make_server 注入

    # 静音默认日志，改成带状态码的简洁一行
    def log_message(self, fmt: str, *args) -> None:
        print(f"[http] {self.address_string()} {fmt % args}")

    # ------------------------------------------------------------------
    def _open_conn(self) -> sqlite3.Connection:
        conn = connect(self.db_path)
        init_schema(conn)
        return conn

    def _send_json(self, status: int, body: dict) -> None:
        data = json.dumps(body, ensure_ascii=False, indent=2).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _read_json(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        if length == 0:
            return {}
        raw = self.rfile.read(length)
        try:
            body = json.loads(raw.decode("utf-8"))
        except json.JSONDecodeError as exc:
            raise service.ServiceError("INVALID_JSON", f"请求体不是合法 JSON: {exc}", 400)
        if not isinstance(body, dict):
            raise service.ServiceError("INVALID_PAYLOAD", "请求体必须是 JSON 对象", 400)
        return body

    def _handle(self, method: str) -> None:
        conn = self._open_conn()
        try:
            status, body = self._route(conn, method)
            self._send_json(status, body)
        except service.ServiceError as exc:
            self._send_json(exc.status, exc.to_body())
        except sqlite3.OperationalError as exc:
            # 写锁等待超时等：提示客户端重读后重试
            self._send_json(409, {"error": {
                "code": "DB_BUSY",
                "message": f"数据库写冲突，请重新读取签表后重试: {exc}",
            }})
        finally:
            conn.close()

    def do_GET(self) -> None:
        self._handle("GET")

    def do_POST(self) -> None:
        self._handle("POST")

    def do_DELETE(self) -> None:
        self._handle("DELETE")

    # ------------------------------------------------------------------
    def _route(self, conn: sqlite3.Connection, method: str) -> tuple[int, dict]:
        path = urlparse(self.path).path.rstrip("/") or "/"
        segments = [s for s in path.split("/") if s]

        # 固定路径
        if method == "GET" and path == "/health":
            return 200, {"status": "ok", "bracket_version": service.get_version(conn)}
        if method == "GET" and path == "/teams":
            return 200, {"teams": service.list_teams(conn)}
        if method == "GET" and path == "/bracket":
            return 200, service.bracket_snapshot(conn)
        if method == "GET" and path == "/matches":
            return 200, service.list_matches(conn)
        if method == "GET" and path == "/corrections":
            return 200, service.list_corrections(conn)
        if method == "GET" and path == "/byes":
            return 200, service.list_available_byes(conn)
        if method == "POST" and path == "/admin/reset":
            payload = self._read_json()
            preset = payload.get("preset", "four")
            reset_bracket(conn, preset)
            return 200, {"reset": True, "preset": preset,
                         "bracket": service.bracket_snapshot(conn)}

        # /matches/{id}/...
        if len(segments) >= 2 and segments[0] == "matches":
            match_id = segments[1]
            tail = segments[2:]

            if method == "GET" and not tail:
                return 200, service.get_match(conn, match_id)
            if method == "GET" and tail == ["entry-check"]:
                return 200, service.entry_check(conn, match_id)
            if method == "POST" and tail == ["results"]:
                payload = self._read_json()
                key = self.headers.get("Idempotency-Key")
                return 200, service.submit_result(conn, match_id, payload, key)
            if method == "DELETE" and tail == ["results"]:
                return 200, service.withdraw_result(conn, match_id)
            if method == "POST" and tail == ["corrections", "preview"]:
                payload = self._read_json()
                return 200, service.correction_preview(conn, match_id, payload)
            if method == "POST" and tail == ["corrections"]:
                payload = self._read_json()
                return 200, service.apply_correction(conn, match_id, payload)
            if method == "POST" and tail == ["bye"]:
                return 200, service.apply_bye(conn, match_id)
            if method == "GET" and len(tail) == 3 and tail[0] == "slots" \
                    and tail[2] == "provenance" and tail[1] in ("a", "b"):
                return 200, service.slot_provenance(conn, match_id, tail[1])

        return 404, {"error": {"code": "NOT_FOUND",
                               "message": f"没有这个接口: {method} {path}"}}


def make_server(host: str, port: int, db_path: str) -> ThreadingHTTPServer:
    ApiHandler.db_path = db_path

    # 首次启动自动播种示例签表
    conn = connect(db_path)
    init_schema(conn)
    row = conn.execute("SELECT 1 FROM bracket_meta WHERE id = 1").fetchone()
    if row is None:
        import os
        reset_bracket(conn, os.environ.get("BRACKET_PRESET", "four"))
    conn.close()

    server = ThreadingHTTPServer((host, port), ApiHandler)
    return server
