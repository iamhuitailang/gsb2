#!/usr/bin/env python3
"""服务启动入口(支持 `python3 -I run_server.py ...`)。

参数与 `python -m catalog_preview.cli serve` 相同, 例如:
    python3 -I run_server.py --port 8080 --data-dir ./.preview_data
"""

import os
import sys

REPO_ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, REPO_ROOT)

from catalog_preview.cli import main  # noqa: E402

if __name__ == "__main__":
    sys.exit(main(["serve", *sys.argv[1:]]))
