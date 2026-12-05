"""标准库 HTTP 服务：对外暴露确认画面 / 发起切换 / 查询状态等接口。

路由总览：
  GET  /                              演示仪表盘（静态单页）
  GET  /api/health                    健康检查 / 启动标识
  GET  /api/state                     全量快照（版本、屏幕、操作、审计、事件）
  GET  /api/versions                  版本列表
  POST /api/versions                  登记待校对画面
  POST /api/versions/<vid>/confirm    确认（校对通过）画面
  GET  /api/screens                   三台屏幕概览
  GET  /api/screens/<sid>             单屏详情 + 该屏全部操作
  POST /api/screens/<sid>/switch      发起切换 {target_version, op_id?, retry_of?}
  GET  /api/operations/<oid>          查询单个操作
  POST /api/operations/<oid>/timeout  看门狗/人工将无回应操作判超时
  POST /api/displays/receipts         虚拟显示端回执入口
  GET  /api/sim/fleet                 虚拟屏控制面：模式与指令记录
  POST /api/sim/screens/<sid>/mode    设置虚拟屏模式 manual/delay/error/offline
  POST /api/sim/screens/<sid>/receipt 驱动虚拟屏发回执（可延迟）
  POST /api/sim/reset                 重置模拟器
"""

from __future__ import annotations

import argparse
import json
import sys
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from .controller import ApiError, Controller
from .simulator import VirtualDisplayFleet

WEB_INDEX = Path(__file__).resolve().parent / "web" / "index.html"


def build_handler(controller: Controller, fleet: VirtualDisplayFleet):
    class Handler(BaseHTTPRequestHandler):
        server_version = "SignageDemo/1.0"

        # 安静一点：只打印一行请求日志到 stderr（demo 会重定向到日志文件）。
        def log_message(self, fmt: str, *args: Any) -> None:  # noqa: A003
            sys.stderr.write(
                f"[{self.log_date_time_string()}] {self.address_string()} {fmt % args}\n"
            )

        # ---------------------------------------------------------- 工具
        def _send_json(self, status: int, payload: Any) -> None:
            body = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _send_html(self, status: int, html: str) -> None:
            body = html.encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _read_json(self) -> dict[str, Any]:
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0:
                return {}
            raw = self.rfile.read(length)
            try:
                data = json.loads(raw.decode("utf-8"))
            except json.JSONDecodeError as exc:
                raise ApiError(400, "BAD_JSON", f"请求体不是合法 JSON: {exc}")
            if not isinstance(data, dict):
                raise ApiError(400, "BAD_REQUEST", "请求体必须是 JSON 对象")
            return data

        def _handle_api_error(self, exc: ApiError) -> None:
            self._send_json(exc.status, exc.to_payload())

        # ---------------------------------------------------------- 路由
        def do_GET(self) -> None:  # noqa: N802
            try:
                path = urlparse(self.path).path
                if path in ("/", "/index.html"):
                    self._send_html(200, WEB_INDEX.read_text(encoding="utf-8"))
                    return
                if path == "/api/health":
                    self._send_json(200, {
                        "ok": True,
                        "service": "signage-switch-demo",
                        "boot_id": controller.boot_id,
                        "state_path": str(controller.state_path),
                    })
                    return
                if path == "/api/state":
                    self._send_json(200, controller.snapshot())
                    return
                if path == "/api/versions":
                    self._send_json(200, {"versions": controller.list_versions()})
                    return
                if path == "/api/screens":
                    snap = controller.snapshot()
                    self._send_json(200, {"screens": list(snap["screens"].values())})
                    return
                if path == "/api/sim/fleet":
                    self._send_json(200, fleet.fleet_snapshot())
                    return

                parts = [p for p in path.split("/") if p]
                # /api/screens/<sid>
                if len(parts) == 3 and parts[0] == "api" and parts[1] == "screens":
                    self._send_json(200, controller.get_screen(parts[2]))
                    return
                # /api/operations/<oid>
                if len(parts) == 3 and parts[0] == "api" and parts[1] == "operations":
                    self._send_json(200, controller.get_operation(parts[2]))
                    return
                self._send_json(404, {"error": {"code": "NOT_FOUND",
                                                "message": f"未知路径: {path}"}})
            except ApiError as exc:
                self._handle_api_error(exc)
            except Exception as exc:  # noqa: BLE001
                traceback.print_exc()
                self._send_json(500, {"error": {"code": "INTERNAL", "message": str(exc)}})

        def do_POST(self) -> None:  # noqa: N802
            try:
                path = urlparse(self.path).path
                body = self._read_json()
                parts = [p for p in path.split("/") if p]

                if path == "/api/versions":
                    vid = body.get("id")
                    if not vid:
                        raise ApiError(400, "BAD_REQUEST", "缺少版本 id")
                    record = controller.register_version(
                        str(vid), name=body.get("name"),
                        artwork=body.get("artwork"), checksum=body.get("checksum"),
                    )
                    self._send_json(201, {"version": record})
                    return

                if path == "/api/displays/receipts":
                    result = controller.apply_receipt(body)
                    self._send_json(200, result)
                    return

                if path == "/api/sim/reset":
                    self._send_json(200, {"fleet": fleet.reset()})
                    return

                # /api/versions/<vid>/confirm
                if (len(parts) == 4 and parts[0] == "api" and parts[1] == "versions"
                        and parts[3] == "confirm"):
                    record = controller.confirm_version(
                        parts[2], name=body.get("name"),
                        checksum=body.get("checksum"), artwork=body.get("artwork"),
                    )
                    self._send_json(200, {"version": record})
                    return

                # /api/screens/<sid>/switch
                if (len(parts) == 4 and parts[0] == "api" and parts[1] == "screens"
                        and parts[3] == "switch"):
                    target = body.get("target_version")
                    if not target:
                        raise ApiError(400, "BAD_REQUEST", "缺少 target_version")
                    op = controller.switch(
                        parts[2], str(target),
                        op_id=body.get("op_id") and str(body["op_id"]),
                        retry_of=body.get("retry_of") and str(body["retry_of"]),
                    )
                    self._send_json(202, {"operation": op})
                    return

                # /api/operations/<oid>/timeout
                if (len(parts) == 4 and parts[0] == "api" and parts[1] == "operations"
                        and parts[3] == "timeout"):
                    op = controller.mark_timeout(
                        parts[2], reason=str(body.get("reason") or "watchdog_timeout"))
                    self._send_json(200, {"operation": op})
                    return

                # /api/sim/screens/<sid>/mode
                if (len(parts) == 5 and parts[0] == "api" and parts[1] == "sim"
                        and parts[2] == "screens" and parts[4] == "mode"):
                    try:
                        sim = fleet.set_mode(
                            parts[3], str(body.get("mode", "manual")),
                            delay_ms=body.get("delay_ms"),
                            error_message=body.get("error_message"),
                        )
                    except KeyError:
                        raise ApiError(404, "SCREEN_NOT_FOUND", f"未知屏幕: {parts[3]}")
                    except ValueError as exc:
                        raise ApiError(400, "BAD_MODE", str(exc))
                    self._send_json(200, {"screen": sim})
                    return

                # /api/sim/screens/<sid>/receipt
                if (len(parts) == 5 and parts[0] == "api" and parts[1] == "sim"
                        and parts[2] == "screens" and parts[4] == "receipt"):
                    try:
                        result = fleet.send_receipt(
                            parts[3], op_id=body.get("op_id"),
                            kind=str(body.get("kind", "ack")),
                            version=body.get("version"),
                            receipt_id=body.get("receipt_id"),
                            delay_ms=int(body.get("delay_ms") or 0),
                            message=body.get("message"),
                        )
                    except KeyError as exc:
                        raise ApiError(404, "NOT_FOUND", str(exc))
                    except RuntimeError as exc:
                        raise ApiError(409, "NO_PENDING_OP", str(exc))
                    except ValueError as exc:
                        raise ApiError(400, "BAD_RECEIPT", str(exc))
                    self._send_json(200, result)
                    return

                self._send_json(404, {"error": {"code": "NOT_FOUND",
                                                "message": f"未知路径: {path}"}})
            except ApiError as exc:
                self._handle_api_error(exc)
            except Exception as exc:  # noqa: BLE001
                traceback.print_exc()
                self._send_json(500, {"error": {"code": "INTERNAL", "message": str(exc)}})

    return Handler


def create_server(state_path: str, host: str, port: int,
                  op_timeout: float = 0.0) -> tuple[ThreadingHTTPServer, Controller, VirtualDisplayFleet]:
    controller = Controller(state_path)
    fleet = VirtualDisplayFleet(controller)
    controller.attach_fleet(fleet)
    if op_timeout and op_timeout > 0:
        controller.start_watchdog(op_timeout)
    handler = build_handler(controller, fleet)
    httpd = ThreadingHTTPServer((host, port), handler)
    httpd.daemon_threads = True
    return httpd, controller, fleet


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="展厅指示牌切换演示服务")
    parser.add_argument("--state", default="data/signage-state.json",
                        help="状态 JSON 文件路径（不存在则预置三台屏与两个确认版本）")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--op-timeout", type=float, default=0.0,
                        help="看门狗超时秒数；0 表示关闭（默认，由 /timeout 接口控制）")
    args = parser.parse_args(argv)

    httpd, controller, _fleet = create_server(
        args.state, args.host, args.port, args.op_timeout
    )
    actual_port = httpd.server_address[1]
    print(
        f"[signage] 服务已启动 http://{args.host}:{actual_port}  "
        f"state={Path(args.state).resolve()}  boot={controller.boot_id}",
        flush=True,
    )
    print("[signage] 仪表盘: GET /   接口文档见 README.md", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n[signage] 收到中断，停止服务", flush=True)
    finally:
        controller.stop_watchdog()
        httpd.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
