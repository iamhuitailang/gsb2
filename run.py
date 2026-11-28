#!/usr/bin/env python3
"""顶层入口: 在 -I 隔离模式下也能找到 par_tool(自行注入绝对路径)。

用法:
  python3 -I run.py runall --workdir work
  python3 -I run.py probe work/samples/fractional_marked.mp4
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from par_tool.cli import main  # noqa: E402

if __name__ == "__main__":
    main(sys.argv[1:])
