"""单文件 JSON 持久化。

- 进程内用 RLock 串行化写事务；
- 跨进程用 fcntl.flock 保护同一个数据文件（演示脚本会重启进程）；
- 每次提交写临时文件再 os.replace 原子替换，宕机不会留下半截 JSON。
"""

from __future__ import annotations

import contextlib
import fcntl
import json
import os
import threading
import uuid

from .errors import ServiceError


def empty_database() -> dict:
    return {
        # seg_key 形如 "zh:p1" -> {lang, seg_id, text, version, updated_at}
        "segments": {},
        # proposal_id -> 提案记录（含提出时的段落快照）
        "proposals": {},
        # 每次发布冻结一份完整双语快照，按发布顺序排列
        "releases": [],
        # 幂等键 -> release_no，保证重发不另起一版
        "idempotency": {},
        # 事件流水，重启后仍可完整追溯
        "audit": [],
        "counters": {"proposal": 0, "release": 0, "event": 0},
    }


class Store:
    def __init__(self, path: str):
        self.path = os.path.abspath(path)
        os.makedirs(os.path.dirname(self.path) or ".", exist_ok=True)
        self._lock_path = self.path + ".lock"
        self._lock_fd = open(self._lock_path, "a+")
        self._rlock = threading.RLock()
        if not os.path.exists(self.path):
            self._atomic_write(empty_database())

    def _atomic_write(self, db: dict) -> None:
        tmp = f"{self.path}.tmp.{uuid.uuid4().hex}"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(db, f, ensure_ascii=False, indent=2)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, self.path)

    def _load(self) -> dict:
        with open(self.path, "r", encoding="utf-8") as f:
            return json.load(f)

    @contextlib.contextmanager
    def txn(self):
        """打开一个串行化事务，yield 可变 db，退出时原子落盘。

        ServiceError 属于业务结果（例如缺项拒绝、冲突拒绝），其审计事件需要保留，
        因此照常提交；其余异常视为程序错误，整体回滚。
        """
        with self._rlock:
            fcntl.flock(self._lock_fd, fcntl.LOCK_EX)
            try:
                db = self._load()
                try:
                    yield db
                except ServiceError:
                    self._atomic_write(db)
                    raise
                else:
                    self._atomic_write(db)
            finally:
                fcntl.flock(self._lock_fd, fcntl.LOCK_UN)

    @contextlib.contextmanager
    def snapshot(self):
        """只读视图，同样加锁，保证读到的是一致状态。"""
        with self._rlock:
            fcntl.flock(self._lock_fd, fcntl.LOCK_SH)
            try:
                yield self._load()
            finally:
                fcntl.flock(self._lock_fd, fcntl.LOCK_UN)
