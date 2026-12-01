#!/usr/bin/env bash
# 运行本地可重复的端到端流程核对（并发保存 / 并发发布与回退 / 重启指向 / 完整性）。
# 透传参数给 scripts/verify_flow.py，例如：scripts/verify.sh --rounds 12
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

cd "${REPO_DIR}"
exec python3 "${REPO_DIR}/scripts/verify_flow.py" "$@"
