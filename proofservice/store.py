"""基于本机文件的持久化存储。

目录布局(数据目录由 PROOF_DATA_DIR 指定, 默认 ./data):

    data/
      idem/<idem_key>.json     幂等记录: 提交请求与任务号的绑定关系
      tasks/<task_id>.json     任务元数据(状态机)
      results/<task_id>.txt    校样结果文件(仅 COMPLETED 任务允许存在)

所有写入都是 "写临时文件 -> fsync -> 原子 rename", 进程在任何时刻被杀,
磁盘上要么是旧版本要么是新版本, 不会出现半个 JSON。
"""

from __future__ import annotations

import hashlib
import json
import os
import threading
from typing import Any, Optional

# 任务状态
PENDING = "PENDING"        # 任务已落盘, 生成尚未开始
RUNNING = "RUNNING"        # 生成中
COMPLETED = "COMPLETED"    # 已完成, 有结果文件
CANCELLED = "CANCELLED"    # 已取消, 不允许有结果文件
HOLD = "HOLD"              # 测试用: 生成暂停, 等待放行/撞车触发

TERMINAL_STATES = (COMPLETED, CANCELLED)


def idempotency_key(client_id: str, request_id: str) -> str:
    """同一发起方 + 同一请求编号 -> 稳定的幂等键。"""
    raw = f"{client_id}\x1f{request_id}".encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def text_digest(text: str) -> str:
    """输入文本的摘要, 用于检测同请求编号下输入是否发生变化。"""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def atomic_write(path: str, payload: dict[str, Any]) -> None:
    """原子写入 JSON: 同目录临时文件 + fsync + rename。"""
    directory = os.path.dirname(path)
    tmp_path = f"{path}.tmp.{os.getpid()}.{threading.get_ident()}"
    with open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp_path, path)
    # 让目录项的变更也落盘, 保证重启后 rename 结果可见。
    try:
        dir_fd = os.open(directory, os.O_RDONLY)
        try:
            os.fsync(dir_fd)
        finally:
            os.close(dir_fd)
    except OSError:
        pass


class TaskStore:
    """封装所有文件读写与锁。

    服务是单进程多线程模型, 这里的锁用于线程间互斥; 文件层面的原子
    rename 保证进程被杀后的磁盘一致性。
    """

    def __init__(self, data_dir: str):
        self.data_dir = data_dir
        self.tasks_dir = os.path.join(data_dir, "tasks")
        self.idem_dir = os.path.join(data_dir, "idem")
        self.results_dir = os.path.join(data_dir, "results")
        for d in (self.tasks_dir, self.idem_dir, self.results_dir):
            os.makedirs(d, exist_ok=True)

        # 全局锁保护"创建"类动作; 每个任务另有一把锁保护状态翻转。
        self.global_lock = threading.Lock()
        self._task_locks: dict[str, threading.Lock] = {}
        self._idem_locks: dict[str, threading.Lock] = {}
        self._lock_guard = threading.Lock()

    # ---- 锁 ----------------------------------------------------------------

    def task_lock(self, task_id: str) -> threading.Lock:
        with self._lock_guard:
            lock = self._task_locks.get(task_id)
            if lock is None:
                lock = threading.Lock()
                self._task_locks[task_id] = lock
            return lock

    def idem_lock(self, key: str) -> threading.Lock:
        with self._lock_guard:
            lock = self._idem_locks.get(key)
            if lock is None:
                lock = threading.Lock()
                self._idem_locks[key] = lock
            return lock

    # ---- 路径 ---------------------------------------------------------------

    def task_path(self, task_id: str) -> str:
        return os.path.join(self.tasks_dir, f"{task_id}.json")

    def idem_path(self, key: str) -> str:
        return os.path.join(self.idem_dir, f"{key}.json")

    def result_path(self, task_id: str) -> str:
        return os.path.join(self.results_dir, f"{task_id}.txt")

    # ---- 任务元数据 ----------------------------------------------------------

    def save_task(self, task: dict[str, Any]) -> None:
        atomic_write(self.task_path(task["task_id"]), task)

    def load_task(self, task_id: str) -> Optional[dict[str, Any]]:
        path = self.task_path(task_id)
        if not os.path.exists(path):
            return None
        with open(path, encoding="utf-8") as f:
            return json.load(f)

    def all_tasks(self) -> list[dict[str, Any]]:
        tasks = []
        for name in os.listdir(self.tasks_dir):
            if not name.endswith(".json"):
                continue
            with open(os.path.join(self.tasks_dir, name), encoding="utf-8") as f:
                tasks.append(json.load(f))
        tasks.sort(key=lambda t: t.get("created_at", ""))
        return tasks

    # ---- 幂等记录 ------------------------------------------------------------

    def save_idem(self, key: str, record: dict[str, Any]) -> None:
        atomic_write(self.idem_path(key), record)

    def load_idem(self, key: str) -> Optional[dict[str, Any]]:
        path = self.idem_path(key)
        if not os.path.exists(path):
            return None
        with open(path, encoding="utf-8") as f:
            return json.load(f)

    def all_idem(self) -> list[dict[str, Any]]:
        records = []
        for name in os.listdir(self.idem_dir):
            if not name.endswith(".json"):
                continue
            with open(os.path.join(self.idem_dir, name), encoding="utf-8") as f:
                records.append(json.load(f))
        return records

    # ---- 结果文件 ------------------------------------------------------------

    def write_result(self, task_id: str, content: str) -> str:
        """原子写入结果文件并返回路径。"""
        path = self.result_path(task_id)
        tmp_path = f"{path}.tmp.{os.getpid()}.{threading.get_ident()}"
        with open(tmp_path, "w", encoding="utf-8") as f:
            f.write(content)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_path, path)
        return path

    def result_exists(self, task_id: str) -> bool:
        return os.path.exists(self.result_path(task_id))

    def remove_result_if_exists(self, task_id: str) -> None:
        """取消路径上的兜底清理: 被取消的任务不允许留下结果文件。"""
        try:
            os.remove(self.result_path(task_id))
        except FileNotFoundError:
            pass

    # ---- 启动清理 ------------------------------------------------------------

    def cleanup_tmp_files(self) -> None:
        """删除上次进程残留的 .tmp.* 文件(原子写中途被杀的产物)。"""
        for directory in (self.tasks_dir, self.idem_dir, self.results_dir):
            for name in os.listdir(directory):
                if ".tmp." in name:
                    try:
                        os.remove(os.path.join(directory, name))
                    except OSError:
                        pass
