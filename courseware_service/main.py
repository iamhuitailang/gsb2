"""本地启动入口：python -m courseware_service.main --port 8000 --data ./data/db.json"""

from __future__ import annotations

import argparse

from .app import build_server


def main() -> None:
    parser = argparse.ArgumentParser(description="双语课件提案审批本地服务")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--data", default="./data/courseware.json", help="JSON 数据文件路径")
    args = parser.parse_args()

    server = build_server(args.host, args.port, args.data)
    print(f"courseware service listening on http://{args.host}:{args.port} (data={args.data})")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
