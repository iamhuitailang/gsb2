"""隔离模式启动器。

`python -I` 会隐含 -P/-E/-s：当前目录和 PYTHONPATH 都不会进入 sys.path，
因此不能直接用 `python -I -m courseware_service.main`。
本启动器把仓库根目录显式插入 sys.path 后再导入本地包，全程不依赖隐式路径，
可在 -I 下安全运行：

    python3 -I run_server.py --port 8000 --data ./data/db.json
"""

from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from courseware_service.main import main  # noqa: E402

if __name__ == "__main__":
    main()
