"""编号服务的 HTTP 客户端与命令行工具。

库用法::

    from numbersvc.client import Client, ApiError
    c = Client("http://127.0.0.1:18080")
    a = c.allocate("ACC01", qty=5, purpose="土壤样品", key="batch-20261202-1")
    print(a["allocation"]["numbers"])

命令行::

    python3 -m numbersvc.client health
    python3 -m numbersvc.client batch-create ACC01 --name 12月验收批
    python3 -m numbersvc.client alloc --batch ACC01 --qty 5 --purpose 土壤样 --key K1
    python3 -m numbersvc.client number ACC01-0001
    python3 -m numbersvc.client void ACC01-0001 --reason 袋体破损
    python3 -m numbersvc.client reprint ACC01-0002 --key RP1
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Any


class ApiError(Exception):
    """服务返回 4xx/5xx。``payload`` 是服务端 JSON 错误体。"""

    def __init__(self, status: int, payload: dict[str, Any]) -> None:
        self.status = status
        self.payload = payload or {}
        self.code = self.payload.get("error")
        self.message = self.payload.get("message") or str(self.payload)
        super().__init__(f"HTTP {status} {self.code}: {self.message}")


class ConnectionFailed(Exception):
    """连不上服务(未启动/端口不对/故障中断)。"""


class Client:
    def __init__(self, base_url: str | None = None, timeout: float = 15.0) -> None:
        if base_url is None:
            port = os.environ.get("SNS_PORT", "18080")
            base_url = os.environ.get("SNS_BASE_URL", f"http://127.0.0.1:{port}")
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout

    def _request(
        self,
        method: str,
        path: str,
        body: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
        timeout: float | None = None,
    ) -> tuple[int, dict[str, Any]]:
        url = f"{self.base_url}{path}"
        req_headers = {"Accept": "application/json"}
        data = None
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            req_headers["Content-Type"] = "application/json; charset=utf-8"
        if headers:
            req_headers.update(headers)
        req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=timeout or self.timeout) as resp:
                raw = resp.read()
                status = resp.status
        except urllib.error.HTTPError as exc:
            raw = exc.read()
            status = exc.code
        except urllib.error.URLError as exc:
            raise ConnectionFailed(f"无法连接编号服务 {url}: {exc.reason}") from exc

        try:
            payload = json.loads(raw.decode("utf-8")) if raw else {}
        except (UnicodeDecodeError, json.JSONDecodeError):
            payload = {"_raw": raw.decode("utf-8", "replace")}
        if status >= 400:
            raise ApiError(status, payload if isinstance(payload, dict) else {"raw": payload})
        return status, payload

    # ------------------------------------------------------------ 便捷方法

    def health(self) -> dict[str, Any]:
        _, payload = self._request("GET", "/api/health", timeout=5)
        return payload

    def create_batch(self, code: str, name: str | None = None) -> dict[str, Any]:
        _, payload = self._request("POST", "/api/batches", {"code": code, "name": name})
        return payload["batch"]

    def list_batches(self) -> list[dict[str, Any]]:
        _, payload = self._request("GET", "/api/batches")
        return payload["batches"]

    def allocate(
        self,
        batch_code: str,
        qty: int,
        purpose: str,
        content: str | None = None,
        key: str | None = None,
    ) -> dict[str, Any]:
        body: dict[str, Any] = {
            "batch_code": batch_code,
            "qty": qty,
            "purpose": purpose,
        }
        if content is not None:
            body["content"] = content
        if key is not None:
            body["idempotency_key"] = key
        _, payload = self._request("POST", "/api/allocations", body)
        return payload["allocation"]

    def get_allocation(self, key: str) -> dict[str, Any]:
        _, payload = self._request("GET", f"/api/allocations/{urllib.parse.quote(key, safe='')}")
        return payload["allocation"]

    def list_allocations(self, batch_code: str | None = None) -> list[dict[str, Any]]:
        path = "/api/allocations"
        if batch_code:
            path += f"?batch_code={urllib.parse.quote(batch_code)}"
        _, payload = self._request("GET", path)
        return payload["allocations"]

    def get_number(self, code: str) -> dict[str, Any]:
        _, payload = self._request("GET", f"/api/numbers/{urllib.parse.quote(code, safe='')}")
        return payload["number"]

    def list_numbers(
        self,
        batch_code: str | None = None,
        status: str | None = None,
        limit: int = 200,
        offset: int = 0,
    ) -> dict[str, Any]:
        qs = [f"limit={limit}", f"offset={offset}"]
        if batch_code:
            qs.append(f"batch_code={urllib.parse.quote(batch_code)}")
        if status:
            qs.append(f"status={status}")
        _, payload = self._request("GET", f"/api/numbers?{'&'.join(qs)}")
        return payload

    def void_number(self, code: str, reason: str | None = None) -> dict[str, Any]:
        _, payload = self._request(
            "POST", f"/api/numbers/{urllib.parse.quote(code, safe='')}/void", {"reason": reason}
        )
        return payload

    def reprint(self, code: str, key: str | None = None) -> dict[str, Any]:
        body: dict[str, Any] = {}
        if key is not None:
            body["idempotency_key"] = key
        _, payload = self._request(
            "POST", f"/api/numbers/{urllib.parse.quote(code, safe='')}/reprint", body
        )
        return payload


# --------------------------------------------------------------------- CLI


def _print_json(obj: Any) -> None:
    print(json.dumps(obj, ensure_ascii=False, indent=2))


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="本地样品袋编号服务客户端")
    parser.add_argument("--base", default=os.environ.get("SNS_BASE_URL"), help="服务地址")
    sub = parser.add_subparsers(dest="cmd", required=True)

    sub.add_parser("health", help="健康检查")

    p_batch = sub.add_parser("batch-create", help="创建批次")
    p_batch.add_argument("code")
    p_batch.add_argument("--name")

    sub.add_parser("batches", help="列出批次")

    p_alloc = sub.add_parser("alloc", help="申请一组连续编号")
    p_alloc.add_argument("--batch", required=True)
    p_alloc.add_argument("--qty", type=int, required=True)
    p_alloc.add_argument("--purpose", required=True, help="编号用途(如: 土壤样品-重金属筛查)")
    p_alloc.add_argument("--content", help="打印内容, 默认与用途相同")
    p_alloc.add_argument("--key", help="申请标记(幂等键); 重试请带同一个")

    p_alloc_get = sub.add_parser("alloc-get", help="按申请标记查原组")
    p_alloc_get.add_argument("key")

    p_num = sub.add_parser("number", help="查单个编号详情")
    p_num.add_argument("code")

    p_list = sub.add_parser("numbers", help="列出编号")
    p_list.add_argument("--batch")
    p_list.add_argument("--status", choices=["active", "voided"])
    p_list.add_argument("--limit", type=int, default=200)

    p_void = sub.add_parser("void", help="废弃编号(废号, 不可逆)")
    p_void.add_argument("code")
    p_void.add_argument("--reason")

    p_rp = sub.add_parser("reprint", help="补打编号(不新增编号)")
    p_rp.add_argument("code")
    p_rp.add_argument("--key", help="补打标记(幂等键)")

    return parser


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[attr-defined]
        except Exception:  # noqa: BLE001
            pass
    args = build_parser().parse_args(argv)
    client = Client(args.base)
    try:
        if args.cmd == "health":
            _print_json(client.health())
        elif args.cmd == "batch-create":
            _print_json(client.create_batch(args.code, args.name))
        elif args.cmd == "batches":
            _print_json(client.list_batches())
        elif args.cmd == "alloc":
            _print_json(
                client.allocate(
                    args.batch, args.qty, args.purpose, content=args.content, key=args.key
                )
            )
        elif args.cmd == "alloc-get":
            _print_json(client.get_allocation(args.key))
        elif args.cmd == "number":
            _print_json(client.get_number(args.code))
        elif args.cmd == "numbers":
            _print_json(client.list_numbers(args.batch, args.status, args.limit))
        elif args.cmd == "void":
            _print_json(client.void_number(args.code, args.reason))
        elif args.cmd == "reprint":
            _print_json(client.reprint(args.code, args.key))
    except ApiError as exc:
        _print_json(exc.payload)
        print(f"[error] {exc.message}", flush=True, file=sys.stderr)
        return 2
    except ConnectionFailed as exc:
        print(f"[error] {exc}", flush=True, file=sys.stderr)
        return 3
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
