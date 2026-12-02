"""通知调度服务: 模板管理、排队、延后、到点执行与重试。"""

from __future__ import annotations

import re
import uuid
from typing import Any

from .clock import Clock
from .store import Delivery, FileStore, Notification, Template

# 占位符形如 {{name}}, 标识符为字母/数字/下划线
_PLACEHOLDER_RE = re.compile(r"\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}")


class ServiceError(Exception):
    """所有业务错误的基类, HTTP 层据此返回 4xx。"""


class TemplateNotFound(ServiceError):
    pass


class NotificationNotFound(ServiceError):
    pass


class MissingPlaceholders(ServiceError):
    def __init__(self, missing: list[str]):
        self.missing = missing
        super().__init__(f"缺少必填占位值: {', '.join(missing)}")


class JobAlreadyStarted(ServiceError):
    pass


class InvalidSchedule(ServiceError):
    pass


def extract_placeholders(text: str) -> list[str]:
    """按出现顺序返回文本中的占位符名(去重)。"""
    seen: dict[str, None] = {}
    for m in _PLACEHOLDER_RE.finditer(text):
        seen.setdefault(m.group(1), None)
    return list(seen.keys())


def render(text: str, values: dict[str, str]) -> str:
    def _sub(m: re.Match[str]) -> str:
        return str(values[m.group(1)])

    return _PLACEHOLDER_RE.sub(_sub, text)


class NotificationService:
    def __init__(self, store: FileStore, clock: Clock):
        self.store = store
        self.clock = clock
        # 构造即恢复上次崩溃遗留的 sending 状态
        self.recovered_ids = store.recover()
        # 最近一轮 tick 中投递失败(留在 sending)的通知及错误, 便于调用方观测
        self.last_failed_ids: list[str] = []
        self.last_error: Exception | None = None

    # ---- 模板 --------------------------------------------------------------

    def save_template(
        self,
        template_id: str,
        title: str,
        body: str,
        required_placeholders: list[str] | None = None,
    ) -> dict[str, Any]:
        """新建或更新模板。required_placeholders 缺省取正文/标题里的占位符。"""
        now = self.clock.now()
        if required_placeholders is None:
            required_placeholders = sorted(
                set(extract_placeholders(title)) | set(extract_placeholders(body))
            )
        with self.store.transaction():
            existing = self.store.get_template(template_id)
            version = existing.version + 1 if existing else 1
            tpl = Template(
                id=template_id,
                title=title,
                body=body,
                required_placeholders=list(required_placeholders),
                updated_at=now,
                version=version,
            )
            self.store.save_template(tpl)
        return self._template_view(tpl)

    def get_template(self, template_id: str) -> dict[str, Any]:
        tpl = self.store.get_template(template_id)
        if tpl is None:
            raise TemplateNotFound(template_id)
        return self._template_view(tpl)

    # ---- 排队 --------------------------------------------------------------

    def enqueue(
        self,
        template_id: str,
        scheduled_at: float,
        recipient: str,
        values: dict[str, str],
    ) -> dict[str, Any]:
        """按某模板排一条通知, 当场拷贝模板快照并校验必填占位值。"""
        tpl = self.store.get_template(template_id)
        if tpl is None:
            raise TemplateNotFound(template_id)

        provided = set(values or {})
        missing = [p for p in tpl.required_placeholders if p not in provided]
        if missing:
            raise MissingPlaceholders(sorted(missing))

        now = self.clock.now()
        notif_id = uuid.uuid4().hex
        snapshot = {
            "template_id": tpl.id,
            "title": tpl.title,
            "body": tpl.body,
            "required_placeholders": list(tpl.required_placeholders),
            "template_version": tpl.version,
            "captured_at": now,
        }
        notif = Notification(
            id=notif_id,
            template_id=tpl.id,
            snapshot=snapshot,
            recipient=recipient,
            values=dict(values),
            scheduled_at=float(scheduled_at),
            status="pending",
            created_at=now,
            updated_at=now,
            history=[{"event": "enqueued", "at": now, "scheduled_at": float(scheduled_at)}],
        )
        with self.store.transaction():
            self.store.save_notification(notif)
        return self._notif_view(notif)

    # ---- 延后 --------------------------------------------------------------

    def reschedule(self, notif_id: str, new_scheduled_at: float) -> dict[str, Any]:
        """延后一条尚未开始(pending)的通知, 只允许改到更晚的时刻。"""
        with self.store.transaction():
            notif = self.store.get_notification(notif_id)
            if notif is None:
                raise NotificationNotFound(notif_id)
            if notif.status != "pending":
                raise JobAlreadyStarted(
                    f"通知 {notif_id} 已进入 {notif.status} 状态, 不能再延后"
                )
            if new_scheduled_at <= notif.scheduled_at:
                raise InvalidSchedule("只允许延后到更晚的时刻")
            old = notif.scheduled_at
            notif.scheduled_at = float(new_scheduled_at)
            notif.updated_at = self.clock.now()
            notif.history.append(
                {"event": "rescheduled", "at": notif.updated_at, "from": old, "to": float(new_scheduled_at)}
            )
            self.store.save_notification(notif)
            return self._notif_view(notif)

    # ---- 执行 --------------------------------------------------------------

    def tick(self) -> list[dict[str, Any]]:
        """处理所有到点的 pending 通知, 返回本次实际落盘的送达记录视图。

        单条通知投递失败(含模拟崩溃)不影响同批其他通知: 失败的那条留在
        sending 状态, 由下次 tick 或重启后的 recover() 兜底。整条链路在
        排他锁内, 状态翻转是 CAS, 因此与 reschedule 撞车时同一条通知
        只会在一个时间点生效, 不会发两次。
        """
        now = self.clock.now()
        delivered_views: list[dict[str, Any]] = []
        self.last_failed_ids: list[str] = []
        for notif in self.store.list_due(now):
            try:
                view = self._run_one(notif.id, now)
            except Exception as exc:
                # 故障点/磁盘错误等: 通知已翻成 sending 并落盘, 留给恢复流程
                self.last_failed_ids.append(notif.id)
                self.last_error = exc
                continue
            if view is not None:
                delivered_views.append(view)
        return delivered_views

    def _run_one(self, notif_id: str, now: float) -> dict[str, Any] | None:
        with self.store.transaction():
            notif = self.store.get_notification(notif_id)
            # CAS: 锁外读到的 due 列表可能已被 reschedule 改期
            if notif is None or notif.status != "pending" or notif.scheduled_at > now:
                return None

            notif.status = "sending"
            notif.attempts += 1
            notif.updated_at = now
            notif.history.append({"event": "sending", "at": now, "attempt": notif.attempts})
            self.store.save_notification(notif)

            # 始终使用排队时的快照渲染 —— 模板后来怎么改都不影响, 重试也是同一份
            title = render(notif.snapshot["title"], notif.values)
            body = render(notif.snapshot["body"], notif.values)
            delivery = Delivery(
                notification_id=notif.id,
                template_id=notif.template_id,
                recipient=notif.recipient,
                title=title,
                body=body,
                sent_at=now,
                attempt=notif.attempts,
            )
            # write_delivery 内部的故障点会抛 SimulatedCrash:
            # 通知留在 sending, 重启时 recover() 决定补标 sent 还是退回 pending
            created = self.store.write_delivery(delivery)

            notif.status = "sent"
            notif.updated_at = self.clock.now()
            notif.history.append(
                {
                    "event": "sent",
                    "at": notif.updated_at,
                    "record_created": created,
                    "attempt": notif.attempts,
                }
            )
            self.store.save_notification(notif)
            return self._delivery_view(delivery) if created else None

    # ---- 查询 --------------------------------------------------------------

    def list_queue(self) -> list[dict[str, Any]]:
        return [self._notif_view(n) for n in self.store.list_notifications()]

    def get_notification(self, notif_id: str) -> dict[str, Any]:
        notif = self.store.get_notification(notif_id)
        if notif is None:
            raise NotificationNotFound(notif_id)
        return self._notif_view(notif)

    def list_deliveries(self) -> list[dict[str, Any]]:
        return [self._delivery_view(d) for d in self.store.list_deliveries()]

    def get_delivery(self, notif_id: str) -> dict[str, Any]:
        delivery = self.store.get_delivery(notif_id)
        if delivery is None:
            raise NotificationNotFound(f"通知 {notif_id} 没有送达记录")
        return self._delivery_view(delivery)

    # ---- 视图 --------------------------------------------------------------

    @staticmethod
    def _template_view(tpl: Template) -> dict[str, Any]:
        return {
            "id": tpl.id,
            "title": tpl.title,
            "body": tpl.body,
            "required_placeholders": list(tpl.required_placeholders),
            "version": tpl.version,
            "updated_at": tpl.updated_at,
        }

    @staticmethod
    def _notif_view(notif: Notification) -> dict[str, Any]:
        return {
            "id": notif.id,
            "template_id": notif.template_id,
            "snapshot": dict(notif.snapshot),
            "recipient": notif.recipient,
            "values": dict(notif.values),
            "scheduled_at": notif.scheduled_at,
            "status": notif.status,
            "attempts": notif.attempts,
            "created_at": notif.created_at,
            "updated_at": notif.updated_at,
            "history": list(notif.history),
        }

    @staticmethod
    def _delivery_view(d: Delivery) -> dict[str, Any]:
        return {
            "notification_id": d.notification_id,
            "template_id": d.template_id,
            "recipient": d.recipient,
            "title": d.title,
            "body": d.body,
            "sent_at": d.sent_at,
            "attempt": d.attempt,
        }
