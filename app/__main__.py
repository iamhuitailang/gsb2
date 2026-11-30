"""启动入口：python -m app --host 127.0.0.1 --port 8000 --event-log data/eventlog.jsonl"""

from __future__ import annotations

import argparse

from .server import create_server


def main():
    parser = argparse.ArgumentParser(description="柜台凭条交接服务")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--event-log", default="data/eventlog.jsonl", help="只追加事件日志路径")
    args = parser.parse_args()

    httpd = create_server(args.host, args.port, args.event_log)
    print(f"凭条交接服务已启动: http://{args.host}:{args.port}")
    print(f"事件日志: {args.event_log}")
    print("按 Ctrl+C 停止")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n正在关闭服务...")
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()
