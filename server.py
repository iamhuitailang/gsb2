#!/usr/bin/env python3
"""根目录兼容入口: 等价于 ``python3 run_server.py`` / ``python3 -m numbersvc.server``。

实际实现位于 ``numbersvc/server.py``。
"""

from numbersvc.server import main

if __name__ == "__main__":
    raise SystemExit(main())
