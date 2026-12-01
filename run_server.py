#!/usr/bin/env python3
"""启动本地样品袋编号服务。

用法:
    python3 run_server.py                         # 默认 127.0.0.1:18080, data/numbers.db
    python3 run_server.py --port 19000 --db /tmp/sns.db
环境变量: SNS_HOST / SNS_PORT / SNS_DB / SNS_FAULT_HOOK(=1 开启故障注入钩子, 仅验收用)
"""

from __future__ import annotations

import sys

# 保证中文启动日志在任意 locale 下都可输出。
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")  # type: ignore[attr-defined]
    except Exception:  # noqa: BLE001
        pass

from numbersvc.server import main  # noqa: E402

if __name__ == "__main__":
    raise SystemExit(main())
