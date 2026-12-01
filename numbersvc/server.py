"""HTTP JSON 服务层。

路由
----
GET  /api/health                         健康检查
GET  /api/batches                        批次列表(含各状态计数与下一号)
POST /api/batches                        新建批次 {code, name?}
GET  /api/allocations?batch_code=        申请记录列表
POST /api/allocations                    申请一组连续编号
                                         {idempotency_key, batch_code, qty,
                                          purpose, content?}
GET  /api/allocations/{key}              按申请标记查原组
GET  /api/numbers?batch_code=&status=    编号列表
GET  /api/numbers/{code}                 编号详情(用途/初次申请/补打次数/历史)
POST /api/numbers/{code}/void            废弃(废号) {reason?}
POST /api/numbers/{code}/reprint         补打 {idempotency_key?}

故障注入(仅验收用): 环境变量 SNS_FAULT_HOOK=1 时, 对带请求头
``X-SNS-Fault: commit-then-exit`` 的写请求, 在事务提交成功、响应发出之前
``os._exit`` 终止进程, 精确模拟「编号已保存但回应未返回 + 服务中断」。
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from .store import VERSION, ServiceError, Store, now_iso

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DB = ROOT / "data" / "numbers.db"
FAULT_EXIT_CODE = 77
FAULT_HEADER = "X-SNS-Fault"
FAULT_MODE_COMMIT_EXIT = "commit-then-exit"


class NumberServiceHandler(BaseHTTPRequestHandler):
    server_version = f"SampleNumberService/{VERSION}"
    store: Store  # 由 main() 挂到 httpd 上

    # 静默默认访问日志的格式噪音? 保留默认日志(重定向到 server.log 便于验收排查)。
    def log_message(self, fmt: str, *args: object) -> None:
        sys.stderr.write(
            f"[{self.log_date_time_string()}] {self.address_string()} {fmt % args}\n"
        )
        sys.stderr.flush()

    # ------------------------------------------------------------- helpers

    def _send_json(self, status: int, payload: dict | list) -> None:
        data = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            # 客户端已断开(故障注入时这是预期路径之一)。
            pass

    def _send_error(self, exc: ServiceError) -> None:
        self._send_json(
            exc.http_status,
            {
                "ok": False,
                "error": exc.code,
                "message": exc.message,
                "details": exc.details,
            },
        )

    def _read_json(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0:
            return {}
        if length > 8 * 1024 * 1024:
            raise ServiceError("请求体过大", code="PAYLOAD_TOO_LARGE", http_status=413)
        raw = self.rfile.read(length)
        if not raw:
            return {}
        try:
            parsed = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ServiceError(
                "请求体不是合法 JSON", code="INVALID_JSON", http_status=400
            ) from exc
        if not isinstance(parsed, dict):
            raise ServiceError("请求体必须是 JSON 对象", code="INVALID_REQUEST", http_status=400)
        return parsed

    def _maybe_fault_inject(self) -> None:
        """提交后、响应前的故障注入钩子。"""
        if os.environ.get("SNS_FAULT_HOOK") != "1":
            return
        if self.headers.get(FAULT_HEADER) == FAULT_MODE_COMMIT_EXIT:
            sys.stderr.write(
                f"[sns][fault] {now_iso()} 故障注入: 事务已提交, 模拟回应丢失并终止进程 "
                f"(exit={FAULT_EXIT_CODE})\n"
            )
            sys.stderr.flush()
            # 不走正常关闭流程: 客户端看到连接中断, 磁盘上的已提交数据保留。
            os._exit(FAULT_EXIT_CODE)

    # ---------------------------------------------------------------- GET

    def do_GET(self) -> None:  # noqa: N802 (stdlib 命名)
        try:
            parsed = urlparse(self.path)
            path = parsed.path.rstrip("/") or "/"
            query = parse_qs(parsed.query)
            store: Store = self.server.store  # type: ignore[attr-defined]

            if path == "/api/health":
                batches = store.list_batches()
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "service": "sample-number-service",
                        "version": VERSION,
                        "time": now_iso(),
                        "db": os.path.abspath(store.db_path),
                        "batches": [
                            {"code": b["code"], "total": b["total"], "next_seq": b["next_seq"]}
                            for b in batches
                        ],
                    },
                )
                return

            if path == "/api/batches":
                self._send_json(200, {"ok": True, "batches": store.list_batches()})
                return

            if path == "/api/allocations":
                batch_code = (query.get("batch_code") or query.get("batch") or [None])[0]
                self._send_json(
                    200,
                    {"ok": True, "allocations": store.list_allocations(batch_code)},
                )
                return

            if path.startswith("/api/allocations/"):
                key = unquote(path[len("/api/allocations/") :])
                payload = store.get_allocation(key)
                if payload is None:
                    raise ServiceError(
                        f"申请标记不存在: {key}", code="ALLOCATION_NOT_FOUND", http_status=404
                    )
                self._send_json(200, {"ok": True, "allocation": payload})
                return

            if path == "/api/numbers":
                batch_code = (query.get("batch_code") or query.get("batch") or [None])[0]
                status = (query.get("status") or [None])[0]
                limit = int((query.get("limit") or ["200"])[0])
                offset = int((query.get("offset") or ["0"])[0])
                result = store.list_numbers(batch_code, status, limit, offset)
                self._send_json(200, {"ok": True, **result})
                return

            if path.startswith("/api/numbers/"):
                code = unquote(path[len("/api/numbers/") :])
                self._send_json(200, {"ok": True, "number": store.get_number(code)})
                return

            self._send_json(404, {"ok": False, "error": "NOT_FOUND", "message": f"未知路径: {path}"})
        except ServiceError as exc:
            self._send_error(exc)
        except Exception:  # noqa: BLE001 - 顶层兜底, 保证错误以 JSON 返回
            traceback.print_exc()
            self._send_json(
                500,
                {"ok": False, "error": "INTERNAL_ERROR", "message": "服务内部错误, 详见服务日志"},
            )

    # --------------------------------------------------------------- POST

    def do_POST(self) -> None:  # noqa: N802
        try:
            parsed = urlparse(self.path)
            path = parsed.path.rstrip("/") or "/"
            body = self._read_json()
            store: Store = self.server.store  # type: ignore[attr-defined]

            if path == "/api/batches":
                batch = store.create_batch(body.get("code"), body.get("name"))
                self._send_json(200 if batch.get("existed") else 201, {"ok": True, "batch": batch})
                return

            if path == "/api/allocations":
                payload = store.allocate(
                    batch_code=body.get("batch_code") or body.get("batch"),
                    qty=body.get("qty"),
                    purpose=body.get("purpose"),
                    content=body.get("content"),
                    key=body.get("idempotency_key") or body.get("key"),
                )
                self._maybe_fault_inject()  # 提交后、响应前的故障点
                self._send_json(200 if payload.get("replayed") else 201, {"ok": True, "allocation": payload})
                return

            # /api/numbers/{code}/void | /reprint
            prefix = "/api/numbers/"
            if path.startswith(prefix):
                rest = unquote(path[len(prefix) :])
                parts = rest.split("/")
                if len(parts) == 2 and parts[1] == "void":
                    result = store.void_number(parts[0], reason=body.get("reason"))
                    self._maybe_fault_inject()
                    self._send_json(200, result)
                    return
                if len(parts) == 2 and parts[1] == "reprint":
                    status, payload = store.reprint_number(
                        parts[0], key=body.get("idempotency_key") or body.get("key")
                    )
                    self._maybe_fault_inject()
                    self._send_json(status, payload)
                    return

            self._send_json(404, {"ok": False, "error": "NOT_FOUND", "message": f"未知路径: {path}"})
        except ServiceError as exc:
            self._send_error(exc)
        except Exception:  # noqa: BLE001
            traceback.print_exc()
            self._send_json(
                500,
                {"ok": False, "error": "INTERNAL_ERROR", "message": "服务内部错误, 详见服务日志"},
            )


def build_server(host: str, port: int, db_path: str) -> ThreadingHTTPServer:
    store = Store(db_path)
    httpd = ThreadingHTTPServer((host, port), NumberServiceHandler)
    httpd.daemon_threads = True
    httpd.store = store  # type: ignore[attr-defined]
    return httpd


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[attr-defined]
        except Exception:  # noqa: BLE001
            pass
    parser = argparse.ArgumentParser(description="本地样品袋编号服务")
    parser.add_argument("--host", default=os.environ.get("SNS_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("SNS_PORT", "18080")))
    parser.add_argument("--db", default=os.environ.get("SNS_DB", str(DEFAULT_DB)))
    args = parser.parse_args(argv)

    httpd = build_server(args.host, args.port, args.db)
    store: Store = httpd.store  # type: ignore[attr-defined]
    print(
        f"[sns] 样品袋编号服务已启动: http://{args.host}:{args.port}  "
        f"(db={os.path.abspath(args.db)}, version={VERSION}, "
        f"fault_hook={'on' if os.environ.get('SNS_FAULT_HOOK') == '1' else 'off'})",
        flush=True,
    )
    try:
        httpd.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        print("\n[sns] 收到中断信号, 正在关闭...", flush=True)
    finally:
        httpd.shutdown()
        httpd.server_close()
        store.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
