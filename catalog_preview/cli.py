"""命令行入口。

用法:
    python -m catalog_preview.cli serve [--host 127.0.0.1] [--port 8080]
                                        [--data-dir ./.preview_data]
                                        [--catalog C001]
    python -m catalog_preview.cli seed  [--data-dir ...] [--catalog C001]

serve 启动时若数据目录为空, 会自动登记样册并预生成两种纸型 x 两种语言
共 4 个样例版本。
"""

from __future__ import annotations

import argparse
import sys

from .server import build_server


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="catalog_preview")
    sub = parser.add_subparsers(dest="command", required=True)

    def add_common(p: argparse.ArgumentParser) -> None:
        p.add_argument("--data-dir", default="./.preview_data")
        p.add_argument("--catalog", default="C001")

    serve_p = sub.add_parser("serve", help="启动本地预览 HTTP 服务")
    add_common(serve_p)
    serve_p.add_argument("--host", default="127.0.0.1")
    serve_p.add_argument("--port", type=int, default=8080)

    seed_p = sub.add_parser("seed", help="登记样册并预生成 4 个样例版本")
    add_common(seed_p)

    args = parser.parse_args(argv)

    if args.command == "seed":
        httpd, service = build_server("127.0.0.1", 0, args.data_dir)
        httpd.server_close()
        service.seed_catalog(args.catalog)
        print(f"已登记样册 {args.catalog}, 预生成 A4/A3 x zh/en 共 4 个版本")
        return 0

    httpd, service = build_server(args.host, args.port, args.data_dir)
    service.seed_catalog(args.catalog)
    print(f"样册预览服务已启动: http://{args.host}:{args.port}")
    print(f"数据目录: {args.data_dir}")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n正在关闭服务...")
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
