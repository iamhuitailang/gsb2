"""JSON 文件存储:每次变更写盘(临时文件 + 原子替换),重启后原样加载。

所有窗口/状态判定都在请求时基于存储的时间戳重新计算,
不依赖运行中的定时器,因此重启不改变语义。
"""
from __future__ import annotations

import json
import os
import threading
from pathlib import Path
from typing import Any, Callable

DEFAULT_STORE = os.environ.get(
    "HANDOVER_STORE",
    str(Path(__file__).resolve().parent.parent / "data" / "store.json"),
)

INITIAL: dict[str, Any] = {
    "clock": "2026-11-30T15:00:00+00:00",
    "seq": 0,
    "config": {"open_before_minutes": 30, "close_after_minutes": 30},
    "shifts": {},
    "records": {},
    "supplements": {},
    "corrections": {},
}


class Store:
    def __init__(self, path: str = DEFAULT_STORE):
        self.path = Path(path)
        self._lock = threading.Lock()
        if self.path.exists():
            self._data = json.loads(self.path.read_text(encoding="utf-8"))
        else:
            self._data = json.loads(json.dumps(INITIAL))
            self._flush()

    @property
    def data(self) -> dict[str, Any]:
        return self._data

    def next_seq(self) -> int:
        self._data["seq"] += 1
        return self._data["seq"]

    def mutate(self, fn: Callable[[dict[str, Any]], Any]) -> Any:
        """在锁内执行变更并落盘,返回 fn 的结果。"""
        with self._lock:
            result = fn(self._data)
            self._flush()
            return result

    def _flush(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(
            json.dumps(self._data, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        os.replace(tmp, self.path)
