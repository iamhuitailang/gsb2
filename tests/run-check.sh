#!/usr/bin/env bash
# 运行骨架工坊 CDP 端到端自检，日志写到 /tmp/skel-cdp-run.log
set -u
cd "$(dirname "$0")/.." || exit 3
node tests/cdp-verify.mjs > /tmp/skel-cdp-run.log 2>&1
echo "EXIT=$?" >> /tmp/skel-cdp-run.log
