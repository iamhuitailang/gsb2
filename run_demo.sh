#!/usr/bin/env bash
# 一键运行端到端演示（自动启动/重启服务进程并核对三台屏幕版本）。
set -euo pipefail
cd "$(dirname "$0")"
exec python3 -m signage.demo "$@"
