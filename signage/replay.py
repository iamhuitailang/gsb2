"""samples/receipts 回执样例的加载、模板渲染与回放。

样例文件有两种写法：
1. 信封式（推荐）：``{"sample_id": ..., "delay_ms": 1500, "receipt": {...}}``
   其中 ``delay_ms`` 仅供人工阅读/脚本参考；demo 调度器自行控制时序。
2. 裸回执：文件本身就是一条 receipt。

字符串里的 ``{{KEY}}`` 会用 --set key=value 或内置变量（NOW_ISO）替换。
"""

from __future__ import annotations

import argparse
import json
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

from .store import now_iso


def load_sample(path: str | Path) -> dict[str, Any]:
    with Path(path).open("r", encoding="utf-8") as f:
        return json.load(f)


def extract_receipt(sample: dict[str, Any]) -> dict[str, Any]:
    if isinstance(sample, dict) and "receipt" in sample and isinstance(sample["receipt"], dict):
        return dict(sample["receipt"])
    return dict(sample)


def render_template(obj: Any, variables: dict[str, str]) -> Any:
    if isinstance(obj, str):
        out = obj
        for key, value in variables.items():
            out = out.replace("{{" + key + "}}", str(value))
        return out
    if isinstance(obj, list):
        return [render_template(v, variables) for v in obj]
    if isinstance(obj, dict):
        return {k: render_template(v, variables) for k, v in obj.items()}
    return obj


def build_variables(extra: dict[str, str] | None = None) -> dict[str, str]:
    variables = {"NOW_ISO": now_iso()}
    if extra:
        variables.update(extra)
    return variables


def render_sample(path: str | Path, variables: dict[str, str] | None = None) -> dict[str, Any]:
    sample = load_sample(path)
    receipt = extract_receipt(sample)
    return render_template(receipt, build_variables(variables))


def post_receipt(base_url: str, receipt: dict[str, Any], timeout: float = 10.0
                 ) -> tuple[int, dict[str, Any]]:
    url = base_url.rstrip("/") + "/api/displays/receipts"
    data = json.dumps(receipt, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        url, data=data, headers={"Content-Type": "application/json"}, method="POST"
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        try:
            return exc.code, json.loads(exc.read().decode("utf-8"))
        except Exception:
            return exc.code, {"error": {"message": str(exc)}}


def replay_file(path: str | Path, base_url: str,
                variables: dict[str, str] | None = None) -> tuple[int, dict[str, Any]]:
    receipt = render_sample(path, variables)
    return post_receipt(base_url, receipt)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="回放一条虚拟显示端回执样例")
    parser.add_argument("sample", help="samples/receipts 下的样例 JSON 路径")
    parser.add_argument("--base-url", default="http://127.0.0.1:8080")
    parser.add_argument("--set", dest="sets", action="append", default=[],
                        metavar="KEY=VALUE", help="替换样例中的 {{KEY}}，可多次")
    args = parser.parse_args(argv)

    variables = {}
    for item in args.sets:
        if "=" not in item:
            print(f"--set 参数应为 KEY=VALUE: {item}", file=sys.stderr)
            return 2
        key, value = item.split("=", 1)
        variables[key] = value

    status, payload = replay_file(args.sample, args.base_url, variables)
    print(f"POST {args.sample} -> HTTP {status}")
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0 if 200 <= status < 300 else 1


if __name__ == "__main__":
    raise SystemExit(main())
