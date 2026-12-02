"""本地纸片分配 HTTP 接口(仅标准库)。

启动:  python3 -m app.server [--host 127.0.0.1] [--port 8000] [--db data/allocation.db]

路由:
  POST /batches                       创建批次(首轮分配)
  GET  /batches/{id}                  查询当前方案
  POST /batches/{id}/confirmations    确认某节点(锁定, 支持并发版本核对)
  POST /batches/{id}/recompute        改总数, 仅重算未确认部分
  GET  /batches/{id}/rounds           逐轮留痕(重启后可查每次确认采用的数字)
  GET  /batches/{id}/confirmations    查询确认记录
  GET  /healthz

变更类请求可带:
  body.expected_version   乐观并发版本核对(不传则不核对)
  header Idempotency-Key  操作重试安全, 同一键回放首次结果
"""
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

from .apportion import ApportionError, ShortfallError
from .store import ConflictError, Store


class Handler(BaseHTTPRequestHandler):
    server_version = "PaperAllocation/1.0"

    # ---------- 基础收发 ----------
    def _send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
        except (json.JSONDecodeError, UnicodeDecodeError):
            raise ApportionError("请求体不是合法 JSON")
        if not isinstance(data, dict):
            raise ApportionError("请求体必须是 JSON 对象")
        return data

    def _idem_key(self):
        return self.headers.get("Idempotency-Key") or None

    def _handle_errors(self, fn):
        try:
            fn()
        except ConflictError as err:
            status = 404 if err.reason == "batch_not_found" else 409
            self._send_json(status, {"error": {"type": err.reason, "message": str(err)}})
        except ShortfallError as err:
            self._send_json(422, {"error": {
                "type": "shortfall",
                "message": str(err),
                "node_path": err.path,
                "reserved": err.reserved,
                "available": err.available,
                "gap": err.gap,
            }})
        except ApportionError as err:
            self._send_json(400, {"error": {"type": "invalid_request", "message": str(err)}})

    # ---------- 路由 ----------
    def do_GET(self):
        path = urlsplit(self.path).path
        path = path.rstrip("/") or "/"

        if path == "/healthz":
            return self._send_json(200, {"status": "ok"})

        parts = path.strip("/").split("/")
        if len(parts) == 2 and parts[0] == "batches":
            return self._handle_errors(lambda: self._get_batch(parts[1]))
        if len(parts) == 3 and parts[0] == "batches" and parts[2] == "rounds":
            return self._handle_errors(lambda: self._list_rounds(parts[1]))
        if len(parts) == 3 and parts[0] == "batches" and parts[2] == "confirmations":
            return self._handle_errors(lambda: self._list_confirmations(parts[1]))
        self._send_json(404, {"error": {"type": "not_found", "message": "未知路由"}})

    def do_POST(self):
        path = urlsplit(self.path).path
        path = path.rstrip("/") or "/"
        if path == "/batches":
            return self._handle_errors(self._create_batch)

        parts = path.strip("/").split("/")
        if len(parts) == 3 and parts[0] == "batches" and parts[2] == "confirmations":
            return self._handle_errors(lambda: self._confirm(parts[1]))
        if len(parts) == 3 and parts[0] == "batches" and parts[2] == "recompute":
            return self._handle_errors(lambda: self._recompute(parts[1]))
        self._send_json(404, {"error": {"type": "not_found", "message": "未知路由"}})

    # ---------- 各接口 ----------
    def _create_batch(self):
        data = self._read_json()
        if "total" not in data or "groups" not in data:
            raise ApportionError("缺少必填字段 total / groups")
        state = self.server.store.create_batch(data["total"], data["groups"])
        self._send_json(201, state)

    def _get_batch(self, batch_id):
        self._send_json(200, self.server.store.get_batch(batch_id))

    def _list_rounds(self, batch_id):
        self._send_json(200, {"batch_id": batch_id,
                              "rounds": self.server.store.list_rounds(batch_id)})

    def _list_confirmations(self, batch_id):
        self._send_json(200, {"batch_id": batch_id,
                              "confirmations": self.server.store.list_confirmations(batch_id)})

    def _confirm(self, batch_id):
        data = self._read_json()
        node_path = data.get("node_path")
        if not isinstance(node_path, str) or not node_path:
            raise ApportionError("缺少必填字段 node_path")
        state, replayed = self.server.store.confirm(
            batch_id, node_path, data.get("expected_version"), self._idem_key())
        self._send_json(200 if replayed else 201,
                        {**state, "idempotent_replayed": replayed})

    def _recompute(self, batch_id):
        data = self._read_json()
        if "total" not in data:
            raise ApportionError("缺少必填字段 total")
        state, replayed = self.server.store.recompute(
            batch_id, data["total"], data.get("expected_version"), self._idem_key())
        self._send_json(200, {**state, "idempotent_replayed": replayed})

    def log_message(self, fmt, *args):  # 安静一点的日志
        self.server.output and super().log_message(fmt, *args)


def build_server(host, port, db_path, quiet=False):
    os.makedirs(os.path.dirname(os.path.abspath(db_path)), exist_ok=True)
    httpd = ThreadingHTTPServer((host, port), Handler)
    httpd.store = Store(db_path)
    httpd.output = not quiet
    return httpd


def main(argv=None):
    import argparse
    parser = argparse.ArgumentParser(description="本地纸片分配接口")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--db", default=os.environ.get("ALLOC_DB", "data/allocation.db"))
    args = parser.parse_args(argv)

    httpd = build_server(args.host, args.port, args.db)
    print(f"纸片分配服务已启动: http://{args.host}:{args.port}  数据库: {args.db}")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.shutdown()
        httpd.store.close()


if __name__ == "__main__":
    main()
