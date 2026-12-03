#!/usr/bin/env bash
# 一键运行端到端演示（含断言、重启复核、HTTP 冒烟）。
set -euo pipefail
cd "$(dirname "$0")/.."
exec python3 scripts/demo.py "$@"
