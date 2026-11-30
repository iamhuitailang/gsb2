"""pytest 启动钩子: 保证 `python -I -m pytest` 也能导入仓库内的 starstack 包。

(-I 隔离模式不把当前目录注入 sys.path, 这里显式插入仓库根目录。)
"""

import os
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)
