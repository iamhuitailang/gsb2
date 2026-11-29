"""HTTP 接口层。用法: python3 server.py [db_path] [port]"""

import json
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

from proofread_service import ProofreadService, ServiceError

DB_PATH = "proofread.db"
PORT = 8377


def make_handler(service):
    class Handler(BaseHTTPRequestHandler):
        def _send(self, code, obj):
            body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _body(self):
            length = int(self.headers.get("Content-Length") or 0)
            if not length:
                return {}
            return json.loads(self.rfile.read(length).decode("utf-8"))

        def _route(self):
            return [p for p in urlparse(self.path).path.split("/") if p]

        def log_message(self, fmt, *args):
            pass  # 静默

        def do_GET(self):
            try:
                parts = self._route()
                if parts == ["api", "samples"]:
                    q = parse_qs(urlparse(self.path).query)
                    status = q.get("status", [None])[0]
                    self._send(200, service.list_samples(status))
                elif parts == ["api", "clock"]:
                    self._send(200, {"now": service.now()})
                elif len(parts) == 3 and parts[:2] == ["api", "samples"]:
                    self._send(200, service.sample_detail(int(parts[2])))
                else:
                    self._send(404, {"error": "not found"})
            except ServiceError as e:
                self._send(409, {"error": e.code, "message": e.message})
            except (ValueError, json.JSONDecodeError) as e:
                self._send(400, {"error": "bad_request", "message": str(e)})

        def do_POST(self):
            try:
                parts = self._route()
                body = self._body()
                if parts == ["api", "claim"]:
                    self._send(200, service.claim(body["proofreader"]))
                elif parts == ["api", "clock", "advance"]:
                    self._send(200, {"now": service.advance_clock(body["seconds"])})
                elif len(parts) == 4 and parts[:2] == ["api", "samples"]:
                    sid = int(parts[2])
                    if parts[3] == "complete":
                        r = service.complete(sid, body["proofreader"], body["assignment_id"])
                    elif parts[3] == "return":
                        r = service.send_back(sid, body["proofreader"], body["assignment_id"])
                    else:
                        self._send(404, {"error": "not found"})
                        return
                    self._send(200, r)
                else:
                    self._send(404, {"error": "not found"})
            except ServiceError as e:
                self._send(409, {"error": e.code, "message": e.message})
            except (KeyError, ValueError, json.JSONDecodeError) as e:
                self._send(400, {"error": "bad_request", "message": str(e)})

    return Handler


def serve(db_path=DB_PATH, port=PORT, lease_seconds=300):
    service = ProofreadService(db_path, lease_seconds=lease_seconds)
    server = ThreadingHTTPServer(("127.0.0.1", port), make_handler(service))
    server.service = service  # 便于测试/演示脚本访问
    print(f"serving on http://127.0.0.1:{port} db={db_path} lease={lease_seconds}s")
    server.serve_forever()


if __name__ == "__main__":
    serve(
        db_path=sys.argv[1] if len(sys.argv) > 1 else DB_PATH,
        port=int(sys.argv[2]) if len(sys.argv) > 2 else PORT,
    )
