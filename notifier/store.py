"""文件存储层。

目录布局::

    data_dir/
      lock                  全局 flock 串行化所有写操作
      templates/<id>.json   模板当前版本
      notifications/<id>.json  通知(含排队时刻的模板快照)
      deliveries/<notif_id>.json  送达记录, 文件名即通知 ID, 天然去重

所有写操作遵循: 同目录临时文件 + fsync + os.replace 原子替换,
配合 lock 文件上的排他锁, 保证状态机翻转与记录落盘的一致性。
"""

from __future__ import annotations

import contextlib
import fcntl
import json
import os
import uuid
from dataclasses import dataclass, field
from typing import Any, Iterator


class SimulatedCrash(RuntimeError):
    """测试故障点抛出: 模拟进程在送达记录写入前/后被 kill。"""


@dataclass
class Template:
    id: str
    title: str
    body: str
    required_placeholders: list[str]
    updated_at: float
    version: int = 1


@dataclass
class Notification:
    id: str
    template_id: str
    # 排队瞬间的模板快照, 之后模板怎么改都与本通知无关
    snapshot: dict[str, Any]
    recipient: str
    values: dict[str, str]
    scheduled_at: float
    status: str  # pending | sending | sent
    created_at: float
    updated_at: float
    attempts: int = 0
    history: list[dict[str, Any]] = field(default_factory=list)


@dataclass
class Delivery:
    notification_id: str
    template_id: str
    recipient: str
    title: str          # 实际发出去的渲染文本
    body: str
    sent_at: float
    attempt: int


def _atomic_write_json(path: str, payload: Any) -> None:
    """临时文件 + fsync + os.replace, 读侧要么看到旧文件要么看到新文件。"""
    directory = os.path.dirname(path)
    os.makedirs(directory, exist_ok=True)
    tmp = os.path.join(directory, f".{os.path.basename(path)}.{uuid.uuid4().hex}.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2, sort_keys=True)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def _read_json(path: str) -> Any | None:
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return None


class FileStore:
    def __init__(self, data_dir: str):
        self.data_dir = os.path.abspath(data_dir)
        self.templates_dir = os.path.join(self.data_dir, "templates")
        self.notifications_dir = os.path.join(self.data_dir, "notifications")
        self.deliveries_dir = os.path.join(self.data_dir, "deliveries")
        for d in (self.templates_dir, self.notifications_dir, self.deliveries_dir):
            os.makedirs(d, exist_ok=True)
        self._lock_path = os.path.join(self.data_dir, "lock")
        os.makedirs(self.data_dir, exist_ok=True)
        with open(self._lock_path, "a", encoding="utf-8"):
            pass
        # 测试故障点, 支持两种指定方式:
        #   布尔标志  -> 下一次 write_delivery 触发(一次性, 自动复位)
        #   通知 ID   -> 仅该通知的 write_delivery 触发(保持到重启, 模拟固定坏点)
        # "before" 在记录落盘之前抛, "after" 在记录已落盘、状态未翻回 sent 时抛
        self.crash_before_delivery_write = False
        self.crash_after_delivery_write = False
        self.crash_before_for_notification: str | None = None
        self.crash_after_for_notification: str | None = None

    # ---- 锁 ----------------------------------------------------------------

    @contextlib.contextmanager
    def transaction(self) -> Iterator[None]:
        """全局排他锁, 保证执行与延后撞车时只有一方能改状态。"""
        with open(self._lock_path, encoding="utf-8") as lock_f:
            fcntl.flock(lock_f.fileno(), fcntl.LOCK_EX)
            try:
                yield
            finally:
                fcntl.flock(lock_f.fileno(), fcntl.LOCK_UN)

    # ---- 模板 --------------------------------------------------------------

    def _template_path(self, template_id: str) -> str:
        return os.path.join(self.templates_dir, f"{template_id}.json")

    def save_template(self, tpl: Template) -> None:
        _atomic_write_json(
            self._template_path(tpl.id),
            {
                "id": tpl.id,
                "title": tpl.title,
                "body": tpl.body,
                "required_placeholders": list(tpl.required_placeholders),
                "updated_at": tpl.updated_at,
                "version": tpl.version,
            },
        )

    def get_template(self, template_id: str) -> Template | None:
        data = _read_json(self._template_path(template_id))
        if data is None:
            return None
        return Template(**data)

    # ---- 通知 --------------------------------------------------------------

    def _notification_path(self, notif_id: str) -> str:
        return os.path.join(self.notifications_dir, f"{notif_id}.json")

    def save_notification(self, n: Notification) -> None:
        _atomic_write_json(
            self._notification_path(n.id),
            {
                "id": n.id,
                "template_id": n.template_id,
                "snapshot": n.snapshot,
                "recipient": n.recipient,
                "values": dict(n.values),
                "scheduled_at": n.scheduled_at,
                "status": n.status,
                "created_at": n.created_at,
                "updated_at": n.updated_at,
                "attempts": n.attempts,
                "history": list(n.history),
            },
        )

    def get_notification(self, notif_id: str) -> Notification | None:
        data = _read_json(self._notification_path(notif_id))
        if data is None:
            return None
        return Notification(**data)

    def list_notifications(self) -> list[Notification]:
        result = []
        for name in sorted(os.listdir(self.notifications_dir)):
            if not name.endswith(".json"):
                continue
            data = _read_json(os.path.join(self.notifications_dir, name))
            if data is not None:
                result.append(Notification(**data))
        result.sort(key=lambda n: (n.scheduled_at, n.id))
        return result

    def list_due(self, now: float) -> list[Notification]:
        return [
            n
            for n in self.list_notifications()
            if n.status == "pending" and n.scheduled_at <= now
        ]

    # ---- 送达记录 -----------------------------------------------------------

    def _delivery_path(self, notif_id: str) -> str:
        # 一条通知对应一个确定文件名, 重复写也不会产生第二条记录
        return os.path.join(self.deliveries_dir, f"{notif_id}.json")

    def delivery_exists(self, notif_id: str) -> bool:
        return os.path.exists(self._delivery_path(notif_id))

    def write_delivery(self, delivery: Delivery) -> bool:
        """原子写入送达记录。

        返回 True 表示本次调用真正落盘; 返回 False 表示记录已存在(幂等)。
        故障点模拟的是「写完记录但进程没机会继续」的真实崩溃窗口,
        因此两种 crash 都在 os.replace 之后/之前抛出, 不会留下半个文件。
        """
        path = self._delivery_path(delivery.notification_id)
        crash_before = (
            self.crash_before_delivery_write
            or self.crash_before_for_notification == delivery.notification_id
        )
        if crash_before:
            self.crash_before_delivery_write = False  # 一次性标志复位
            raise SimulatedCrash("crash before delivery record write")
        if os.path.exists(path):
            return False
        _atomic_write_json(
            path,
            {
                "notification_id": delivery.notification_id,
                "template_id": delivery.template_id,
                "recipient": delivery.recipient,
                "title": delivery.title,
                "body": delivery.body,
                "sent_at": delivery.sent_at,
                "attempt": delivery.attempt,
            },
        )
        crash_after = (
            self.crash_after_delivery_write
            or self.crash_after_for_notification == delivery.notification_id
        )
        if crash_after:
            self.crash_after_delivery_write = False  # 一次性标志复位
            raise SimulatedCrash("crash after delivery record write")
        return True

    def get_delivery(self, notif_id: str) -> Delivery | None:
        data = _read_json(self._delivery_path(notif_id))
        if data is None:
            return None
        return Delivery(**data)

    def list_deliveries(self) -> list[Delivery]:
        result = []
        for name in sorted(os.listdir(self.deliveries_dir)):
            if not name.endswith(".json"):
                continue
            data = _read_json(os.path.join(self.deliveries_dir, name))
            if data is not None:
                result.append(Delivery(**data))
        result.sort(key=lambda d: (d.sent_at, d.notification_id))
        return result

    # ---- 崩溃恢复 -----------------------------------------------------------

    def recover(self) -> list[str]:
        """启动恢复: 处理上次进程死在 sending 状态的通知。

        - 送达记录已在 -> 补标 sent, 不重复生成记录
        - 送达记录缺失 -> 退回 pending, 等下一轮 tick 重新投递(重试同一份快照)
        """

        recovered: list[str] = []
        for n in self.list_notifications():
            if n.status != "sending":
                continue
            if self.delivery_exists(n.id):
                n.status = "sent"
                n.history.append({"event": "recovered_as_sent"})
            else:
                n.status = "pending"
                n.history.append({"event": "recovered_to_pending"})
            self.save_notification(n)
            recovered.append(n.id)
        return recovered
