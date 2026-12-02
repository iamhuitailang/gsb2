"""标准库 HTTP 接口, 无第三方依赖。"""

from __future__ import annotations

import json
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from .store import Store, TournamentError

ROUTES = [
    ("POST", re.compile(r"^/api/tournaments$"), "create_tournament"),
    ("GET", re.compile(r"^/api/tournaments/([^/]+)$"), "get_bracket"),
    ("GET", re.compile(r"^/api/tournaments/([^/]+)/matches/([^/]+)$"), "get_match"),
    ("POST", re.compile(r"^/api/tournaments/([^/]+)/matches/([^/]+)/result$"), "report_result"),
    ("POST", re.compile(r"^/api/tournaments/([^/]+)/matches/([^/]+)/result/retract$"), "retract_result"),
    ("POST", re.compile(r"^/api/tournaments/([^/]+)/matches/([^/]+)/correction/preview$"), "plan_correction"),
    ("POST", re.compile(r"^/api/tournaments/([^/]+)/matches/([^/]+)/correction$"), "correct_result"),
    ("GET", re.compile(r"^/api/tournaments/([^/]+)/results$"), "list_results"),
    ("GET", re.compile(r"^/api/tournaments/([^/]+)/corrections$"), "list_corrections"),
    ("GET", re.compile(r"^/api/tournaments/([^/]+)/byes$"), "list_byes"),
]


def dispatch(store: Store, method: str, path: str, body):
    if path == "/api/health":
        return 200, {"ok": True}
    for route_method, pattern, handler in ROUTES:
        if route_method != method:
            continue
        match = pattern.match(path)
        if not match:
            continue
        args = list(match.groups())
        if handler == "create_tournament":
            if not isinstance(body, dict):
                raise TournamentError("invalid_body", "请求体必须是 JSON 对象")
            return 201, store.create_tournament(
                body.get("name", ""), body.get("teams"), body.get("preset")
            )
        tid = args[0]
        if handler in ("get_bracket", "list_results", "list_corrections", "list_byes"):
            return 200, getattr(store, handler)(tid)
        if handler == "get_match":
            return 200, store.get_match(tid, args[1])
        if body is not None and not isinstance(body, dict):
            raise TournamentError("invalid_body", "请求体必须是 JSON 对象")
        body = body or {}
        if handler == "retract_result":
            return 200, store.retract_result(tid, args[1], body.get("result_id"))
        score_a, score_b = body.get("score_a"), body.get("score_b")
        if handler == "report_result":
            return 201, store.report_result(
                tid,
                args[1],
                score_a,
                score_b,
                expected_team_a=body.get("team_a"),
                expected_team_b=body.get("team_b"),
            )
        kwargs = dict(score_a=score_a, score_b=score_b)
        if handler == "plan_correction":
            return 200, store.plan_correction(tid, args[1], **kwargs)
        kwargs["expected_version"] = body.get("bracket_version")
        kwargs["old_result_id"] = body.get("old_result_id")
        return 200, store.correct_result(tid, args[1], **kwargs)
    raise TournamentError(
        "not_found", f"没有匹配的路由: {method} {path}", 404
    )


def make_handler(store: Store):
    class Handler(BaseHTTPRequestHandler):
        server_version = "TournamentHTTP/1.0"

        def _read_body(self):
            length = int(self.headers.get("Content-Length") or 0)
            if not length:
                return None
            raw = self.rfile.read(length)
            try:
                return json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                raise TournamentError("invalid_json", "请求体不是合法 JSON")

        def _send(self, status, payload):
            raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def _handle(self, method):
            path = self.path.split("?", 1)[0]
            try:
                body = self._read_body() if method in ("POST", "PUT", "PATCH") else None
                status, payload = dispatch(store, method, path, body)
            except TournamentError as exc:
                self._send(exc.status, exc.to_dict())
            except Exception as exc:  # noqa: BLE001 - 统一 500, 不让线程崩掉
                self._send(500, {"error": "internal_error", "message": str(exc)})
            else:
                self._send(status, payload)

        def do_GET(self):
            self._handle("GET")

        def do_POST(self):
            self._handle("POST")

        def log_message(self, fmt, *args):
            return

    return Handler


def serve(db_path, host="127.0.0.1", port=8765):
    store = Store(db_path)
    server = ThreadingHTTPServer((host, port), make_handler(store))
    return server


def main(argv=None):
    import argparse

    parser = argparse.ArgumentParser(description="四队小赛程签表接口")
    parser.add_argument("--db", default="tournament.db", help="SQLite 文件路径")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args(argv)
    server = serve(args.db, args.host, args.port)
    print(f"listening on http://{args.host}:{args.port} (db={args.db})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
