#!/usr/bin/env bash
# 本地启动模板发布服务（默认 127.0.0.1:8765，数据库 data/esl_template.db）。
# 可用环境变量覆盖：ESL_HOST / ESL_PORT / ESL_DB，或直接追加命令行参数，例如：
#   scripts/run.sh --port 9000 --db /tmp/esl.db
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

cd "${REPO_DIR}"
exec python3 -m esl_publish.server \
  --host "${ESL_HOST:-127.0.0.1}" \
  --port "${ESL_PORT:-8765}" \
  --db "${ESL_DB:-data/esl_template.db}" \
  "$@"
