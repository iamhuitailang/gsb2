#!/usr/bin/env bash
# 单独启动切换服务（用于手动 curl / 打开仪表盘 http://127.0.0.1:8080）。
set -euo pipefail
cd "$(dirname "$0")"
export STATE_FILE="${STATE_FILE:-data/signage-state.json}"
export HOST="${HOST:-127.0.0.1}"
export PORT="${PORT:-8080}"
exec python3 -m signage.server --state "$STATE_FILE" --host "$HOST" --port "$PORT" "$@"
