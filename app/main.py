"""服务入口：python -m app.main [--db data/revision.db] [--host 127.0.0.1] [--port 8080]"""

from __future__ import annotations

import argparse
import os
import sys

# 允许直接 `python app/main.py` 启动时也能 import 到 app 包
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.seed import seed_if_empty  # noqa: E402
from app.server import build_server  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description="本地文档修订日志服务")
    parser.add_argument("--db", default=os.environ.get("REVISION_DB", "data/revision.db"))
    parser.add_argument("--host", default=os.environ.get("REVISION_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("REVISION_PORT", "8080")))
    args = parser.parse_args()

    os.makedirs(os.path.dirname(os.path.abspath(args.db)), exist_ok=True)
    server = build_server(args.db, args.host, args.port)
    if os.environ.get("REVISION_SEED", "1") != "0":
        seeded = seed_if_empty(server.store)  # type: ignore[attr-defined]
    else:
        seeded = False

    print(f"修订日志服务已启动: http://{args.host}:{args.port}")
    print(f"数据库: {args.db}（{'首次启动，已写入内置修订' if seeded else '沿用已有数据'}）")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n正在关闭服务 ...")
    finally:
        server.server_close()
        server.store.close()  # type: ignore[attr-defined]


if __name__ == "__main__":
    main()
