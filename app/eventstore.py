"""只追加的 JSONL 事件日志。

每条事件占一行 JSON，带全局递增 seq。当前状态不单独持久化，
完全靠重放日志得到（见 app.service.replay_events），所以日志本身
就能用来核对凭条的全部去向。
"""

from __future__ import annotations

import json
import os
import threading


class EventStore:
    def __init__(self, path: str):
        self.path = path
        self._lock = threading.Lock()
        self._seq = 0
        parent = os.path.dirname(os.path.abspath(path))
        os.makedirs(parent, exist_ok=True)
        if os.path.exists(path):
            # 启动重放前先把 seq 对齐到日志末尾，避免重启后序号撞车
            with open(path, "r", encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    event = json.loads(line)
                    self._seq = max(self._seq, event["seq"])

    @property
    def seq(self) -> int:
        """最后一条事件的序号。"""
        return self._seq

    def append(self, event_type: str, payload: dict) -> dict:
        """原子地追加一条事件，返回落盘后的完整事件。"""
        event = {"seq": self._seq + 1, "type": event_type, "payload": payload}
        line = json.dumps(event, ensure_ascii=False)
        with self._lock:
            with open(self.path, "a", encoding="utf-8") as f:
                f.write(line + "\n")
                f.flush()
                os.fsync(f.fileno())
            self._seq = event["seq"]
        return event

    def read_all(self) -> list[dict]:
        if not os.path.exists(self.path):
            return []
        events = []
        with open(self.path, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line:
                    events.append(json.loads(line))
        return events
