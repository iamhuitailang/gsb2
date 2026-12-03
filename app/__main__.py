"""本机启动入口。

用法：
    python3 -m app                          # 默认 127.0.0.1:8765，库文件 data/bracket.db
    BRACKET_PRESET=bye python3 -m app       # 首启播种“三队 + 空位”预设
    PORT=9000 DB_PATH=/tmp/x.db python3 -m app
"""
from __future__ import annotations

import os

from .db import connect, init_schema
from .seed import reset_bracket
from .server import make_server


def main() -> None:
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "8765"))
    db_path = os.environ.get("DB_PATH", "data/bracket.db")

    # 独立空库时保证有种子数据
    conn = connect(db_path)
    init_schema(conn)
    if conn.execute("SELECT 1 FROM bracket_meta WHERE id = 1").fetchone() is None:
        reset_bracket(conn, os.environ.get("BRACKET_PRESET", "four"))
    conn.close()

    server = make_server(host, port, db_path)
    print(f"赛程接口已启动: http://{host}:{port}  (db={db_path})")
    print("健康检查: GET /health   完整签表: GET /bracket")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n收到中断，退出。")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
