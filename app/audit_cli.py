"""离线审计命令行：不启动服务，直接从事件日志核对凭条去向。

用法：python -m app.audit_cli --event-log data/eventlog.jsonl
退出码 0 表示核对通过，1 表示发现问题（可接进脚本/CI）。
"""

from __future__ import annotations

import argparse
import json
import sys

from .audit import build_audit_report
from .eventstore import EventStore


def main() -> int:
    parser = argparse.ArgumentParser(description="凭条交接日志离线审计")
    parser.add_argument("--event-log", default="data/eventlog.jsonl")
    args = parser.parse_args()

    store = EventStore(args.event_log)
    events = store.read_all()
    report = build_audit_report(events)
    # stdout 只输出 JSON，方便程序解析；人类提示走 stderr
    print(json.dumps(report, ensure_ascii=False, indent=2))
    if report["ok"]:
        print(
            "\n核对通过：凭条总数与初始样例一致，每条交接终态唯一，没有凭条丢失。",
            file=sys.stderr,
        )
        return 0
    print("\n核对失败，问题见上。", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
