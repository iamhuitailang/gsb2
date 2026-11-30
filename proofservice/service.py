"""校样任务服务: 幂等提交、状态机、取消/完成互斥、重启恢复。

状态机:

    PENDING --生成开始--> RUNNING --完成成功--> COMPLETED (有结果文件)
                        |
                        +--取消------> CANCELLED (无结果文件)

    HOLD 是测试专用状态: 任务生成到一半被挂起, 可以精确地让"取消"和
    "完成"在同一时刻触发, 复现撞车时序。

关键并发约定:
  * 同一个任务的任何状态翻转都持有 store.task_lock, 并在锁内二次检查
    当前状态; 取消与完成因此天然互斥, 先抢到锁的一方获胜, 另一方
    看到终态后直接放弃。
  * 结果文件先于 COMPLETED 状态落盘; CANCELLED 路径上兜底删除结果
    文件。磁盘上"结果文件存在"与"任务已完成"始终保持一致。
  * 幂等记录是提交动作的提交点: 它先于任务文件落盘, 记录里的
    task_id 一旦确定, 任何重试(包括进程重启后的重试)都只会拿到
    同一个任务号。
"""

from __future__ import annotations

import logging
import random
import threading
import time
import uuid
from datetime import datetime, timezone
from typing import Any

from .proofreader import proofread
from .store import (
    CANCELLED,
    COMPLETED,
    HOLD,
    PENDING,
    RUNNING,
    TaskStore,
    TERMINAL_STATES,
    idempotency_key,
    text_digest,
)

logger = logging.getLogger("proofservice")


class ServiceError(Exception):
    """业务错误, HTTP 层据此映射状态码。"""

    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


class ProofService:
    def __init__(self, store: TaskStore, generation_seconds: float = 1.0):
        self.store = store
        self.generation_seconds = generation_seconds
        # HOLD 状态任务的放行事件, 仅存内存: 重启后不会有任务停在 HOLD。
        self._hold_events: dict[str, threading.Event] = {}

    # ---- 提交(幂等) ---------------------------------------------------------

    def submit(
        self,
        client_id: str,
        request_id: str,
        text: str,
        hold: bool = False,
    ) -> tuple[dict[str, Any], bool]:
        """提交一份校样任务。

        返回 (任务元数据, 是否新建)。相同 (client_id, request_id) 的
        重试返回同一个任务; 同编号但输入不同抛 409。
        """
        key = idempotency_key(client_id, request_id)
        digest = text_digest(text)
        store = self.store

        # 按幂等键加锁: 两个同时到达的相同请求在这里串行化,
        # 第二个请求只能看到第一个请求落盘后的记录。
        with store.idem_lock(key):
            record = store.load_idem(key)
            if record is not None:
                if record["text_digest"] != digest:
                    raise ServiceError(
                        409,
                        f"请求编号 {request_id!r} 已被用于另一份不同的输入, "
                        "拒绝复用任务编号",
                    )
                task = store.load_task(record["task_id"])
                if task is None:
                    # 进程在幂等记录落盘后、任务文件落盘前被杀。
                    # 以幂等记录为准把任务补回来, 任务号保持不变。
                    task = self._rebuild_task(record)
                logger.info("幂等命中: key=%s task=%s", key[:12], task["task_id"])
                return task, False

            task_id = uuid.uuid4().hex
            now = _now()
            task = {
                "task_id": task_id,
                "client_id": client_id,
                "request_id": request_id,
                "text": text,
                "text_digest": digest,
                "status": HOLD if hold else PENDING,
                "created_at": now,
                "updated_at": now,
                "finished_at": None,
                "result_file": None,
                "proofread_text": None,
                "generation": 0,  # 生成尝试次数, 用于验证重启不产生第二份结果
            }
            record = {
                "idem_key": key,
                "client_id": client_id,
                "request_id": request_id,
                "text": text,
                "text_digest": digest,
                "task_id": task_id,
                "created_at": now,
            }

            # 幂等记录先落盘(提交点), 任务文件紧随其后。两者都是原子写。
            store.save_idem(key, record)
            store.save_task(task)
            logger.info("新建任务: task=%s request=%s", task_id, request_id)

        self._spawn_worker(task_id, hold=hold)
        return task, True

    def _rebuild_task(self, record: dict[str, Any]) -> dict[str, Any]:
        """从幂等记录重建丢失的任务文件(极窄崩溃窗口的自愈)。

        幂等记录是提交动作的提交点, 原文也保存在里面, 因此重建出的
        任务与原任务完全一致, 任务号不变。
        """
        task_id = record["task_id"]
        now = _now()
        task = {
            "task_id": task_id,
            "client_id": record["client_id"],
            "request_id": record["request_id"],
            "text": record["text"],
            "text_digest": record["text_digest"],
            "status": PENDING,
            "created_at": record.get("created_at", now),
            "updated_at": now,
            "finished_at": None,
            "result_file": None,
            "proofread_text": None,
            "generation": 0,
        }
        self.store.save_task(task)
        logger.warning("任务文件缺失, 已按幂等记录重建: task=%s", task_id)
        return task

    # ---- 生成线程 ------------------------------------------------------------

    def _spawn_worker(self, task_id: str, hold: bool) -> None:
        if hold:
            self._hold_events[task_id] = threading.Event()
        thread = threading.Thread(
            target=self._run_generation,
            args=(task_id, hold),
            name=f"proof-{task_id[:8]}",
            daemon=True,
        )
        thread.start()

    def _run_generation(self, task_id: str, hold: bool) -> None:
        store = self.store
        try:
            with store.task_lock(task_id):
                task = store.load_task(task_id)
                if task is None or task["status"] in TERMINAL_STATES:
                    return
                task["status"] = HOLD if hold else RUNNING
                task["generation"] += 1
                task["updated_at"] = _now()
                store.save_task(task)

            if hold:
                # 挂起直到测试显式放行, 或者进程退出(daemon 线程随之结束)。
                # 事件只由 cancel() 移除; 若已被取消, 这里跳过等待,
                # 直接走 finish, 由终态检查拒绝这次迟到的完成。
                event = self._hold_events.get(task_id)
                if event is not None:
                    event.wait()
            else:
                time.sleep(self.generation_seconds)

            self.finish(task_id)
        except Exception:  # noqa: BLE001 - 工作线程不能把异常吞掉后无声卡死
            logger.exception("生成线程异常: task=%s", task_id)

    def finish(self, task_id: str) -> dict[str, Any]:
        """把任务推进到 COMPLETED。幂等: 终态任务重复调用不产生第二份结果。"""
        store = self.store
        with store.task_lock(task_id):
            task = store.load_task(task_id)
            if task is None:
                raise ServiceError(404, f"任务不存在: {task_id}")
            if task["status"] == COMPLETED:
                logger.info("任务已完成, 重复完成请求被忽略: task=%s", task_id)
                return task
            if task["status"] == CANCELLED:
                # 撞车场景: 取消已获胜, 完成方放弃, 且不允许留下文件。
                logger.info("任务已取消, 完成请求被拒绝: task=%s", task_id)
                raise ServiceError(409, "任务已取消, 不能再完成")

            result = proofread(task["text"])
            path = store.write_result(task_id, result)  # 文件先落盘
            task["status"] = COMPLETED                  # 状态随后翻转
            task["proofread_text"] = result
            task["result_file"] = path
            task["finished_at"] = _now()
            task["updated_at"] = task["finished_at"]
            store.save_task(task)
            logger.info("任务完成: task=%s", task_id)
            return task

    def cancel(self, task_id: str) -> dict[str, Any]:
        """取消任务。与 finish 共用同一把任务锁, 撞车时只有一方获胜。"""
        store = self.store
        with store.task_lock(task_id):
            task = store.load_task(task_id)
            if task is None:
                raise ServiceError(404, f"任务不存在: {task_id}")
            if task["status"] == CANCELLED:
                return task  # 取消本身幂等
            if task["status"] == COMPLETED:
                raise ServiceError(409, "任务已完成, 不能取消")

            store.remove_result_if_exists(task_id)  # 兜底: 取消方不留下文件
            task["status"] = CANCELLED
            task["result_file"] = None
            task["proofread_text"] = None
            task["finished_at"] = _now()
            task["updated_at"] = task["finished_at"]
            store.save_task(task)
            logger.info("任务取消: task=%s", task_id)

        # 唤醒可能挂起在 HOLD 上的生成线程; 它醒来后 finish 会看到
        # CANCELLED 并拒绝完成。先 set 再移除, 保证已经拿到事件引用、
        # 正阻塞在 wait() 上的线程也能立刻醒来。
        event = self._hold_events.pop(task_id, None)
        if event is not None:
            event.set()
        return task

    def trigger_cancel_completion_race(
        self, task_id: str
    ) -> dict[str, Any]:
        """测试专用: 让取消和完成在同一时刻(同一屏障)触发。

        两个线程在 barrier 上对齐后同时抢同一把任务锁, 谁先拿到锁
        谁获胜, 结果完全由状态机保证, 不允许出现"既取消又有文件"。
        """
        task = self.store.load_task(task_id)
        if task is None:
            raise ServiceError(404, f"任务不存在: {task_id}")
        if task["status"] != HOLD:
            raise ServiceError(
                409, f"撞车触发只接受 HOLD 状态的任务, 当前状态: {task['status']}"
            )

        barrier = threading.Barrier(2)
        outcomes: dict[str, str] = {}

        def do_cancel() -> None:
            barrier.wait()
            # 模拟两个请求在网络/调度上的微小时间差, 让锁的归属真实随机。
            time.sleep(random.uniform(0, 0.005))
            try:
                self.cancel(task_id)
                outcomes["cancel"] = "won"
            except ServiceError as exc:
                outcomes["cancel"] = f"lost: {exc.message}"

        def do_finish() -> None:
            barrier.wait()
            time.sleep(random.uniform(0, 0.005))
            try:
                self.finish(task_id)
                outcomes["finish"] = "won"
            except ServiceError as exc:
                outcomes["finish"] = f"lost: {exc.message}"

        t1 = threading.Thread(target=do_cancel, name="race-cancel")
        t2 = threading.Thread(target=do_finish, name="race-finish")
        t1.start()
        t2.start()
        t1.join()
        t2.join()

        # 放行原生成线程, 让它再走一次 finish: 用来证明终态之后的
        # 迟到完成是幂等的, 不会制造第二份结果。若取消方获胜,
        # cancel() 已把事件移除, 这里无需处理。
        event = self._hold_events.get(task_id)
        if event is not None:
            event.set()

        final = self.store.load_task(task_id)
        return {"outcomes": outcomes, "task": final}

    def release_hold(self, task_id: str) -> dict[str, Any]:
        """手动放行 HOLD 任务(演示/调试用)。

        事件仍在字典里即说明生成线程还挂着; 已取消或重启恢复的任务
        没有挂起事件, 返回 409。
        """
        task = self.store.load_task(task_id)
        if task is None:
            raise ServiceError(404, f"任务不存在: {task_id}")
        event = self._hold_events.get(task_id)
        if event is None:
            raise ServiceError(409, "任务不处于挂起状态(可能已结束或被重启恢复)")
        event.set()
        return task

    # ---- 查询 ----------------------------------------------------------------

    def get_task(self, task_id: str) -> dict[str, Any]:
        task = self.store.load_task(task_id)
        if task is None:
            raise ServiceError(404, f"任务不存在: {task_id}")
        return task

    def list_tasks(self) -> list[dict[str, Any]]:
        return self.store.all_tasks()

    def get_result(self, task_id: str) -> tuple[str, str]:
        """返回 (结果内容, 文件路径)。取消/未完成的任务没有结果文件。"""
        task = self.get_task(task_id)
        if task["status"] != COMPLETED:
            raise ServiceError(
                409, f"任务当前状态为 {task['status']}, 没有可下载的结果文件"
            )
        path = self.store.result_path(task_id)
        with open(path, encoding="utf-8") as f:
            return f.read(), path

    # ---- 重启恢复 -------------------------------------------------------------

    def recover(self) -> dict[str, int]:
        """进程启动时调用: 扫描磁盘, 把未完成的任务重新挂起生成。

        * 以幂等记录为准补全缺失的任务文件;
        * PENDING / RUNNING / HOLD 一律重新生成(原线程随旧进程消失);
        * 终态任务原样保留, 绝不重新生成, 因此不会产生第二份成功结果;
        * 清理非终态任务名下不该存在的结果文件。
        """
        store = self.store
        store.cleanup_tmp_files()

        rebuilt = 0
        restarted = 0
        for record in store.all_idem():
            task_id = record["task_id"]
            task = store.load_task(task_id)
            if task is None:
                self._rebuild_task(record)
                rebuilt += 1

        for task in store.all_tasks():
            task_id = task["task_id"]
            status = task["status"]
            if status in TERMINAL_STATES:
                if status == CANCELLED and store.result_exists(task_id):
                    # 不变量修复: 取消的任务不允许有结果文件。
                    store.remove_result_if_exists(task_id)
                    task["result_file"] = None
                    store.save_task(task)
                continue

            if store.result_exists(task_id):
                # 结果文件已写但状态没翻到 COMPLETED 就被杀: 不直接信任
                # 半成品, 删除后重新生成, 保证成功结果只产出一次。
                store.remove_result_if_exists(task_id)

            task["status"] = PENDING
            task["updated_at"] = _now()
            store.save_task(task)
            self._spawn_worker(task_id, hold=False)
            restarted += 1
            logger.info("恢复未完成任务并重新生成: task=%s 上次状态=%s",
                        task_id, status)

        if rebuilt or restarted:
            logger.info("恢复完成: 重建任务 %d 个, 重新生成 %d 个",
                        rebuilt, restarted)
        return {"rebuilt": rebuilt, "restarted": restarted}
