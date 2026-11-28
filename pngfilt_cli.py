#!/usr/bin/env python3
"""薄包装：让命令行在隔离模式（python -I）下也能找到同目录的 pngfilt 包。

普通用法：  python3 pngfilt_cli.py synth --out out
读不可信目录里的 PNG 时：python3 -I pngfilt_cli.py inspect /path/dir/x.png --out out
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from pngfilt.cli import main  # noqa: E402

if __name__ == "__main__":
    raise SystemExit(main())
