#!/usr/bin/env bash
# 一键运行全部端到端测试。
# 测试会自行在临时目录起/杀真实服务进程, 不占用 8080 端口, 也不污染 ./data。
set -euo pipefail

cd "$(dirname "$0")"

# -I: 隔离模式运行, 不吸收当前目录/环境里的第三方包或同名模块
# (测试子进程在 server_helper 里改用 -P + 显式 PYTHONPATH 启动服务)。
exec python3 -I -m unittest discover -s tests -v
