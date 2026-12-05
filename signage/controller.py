"""切换控制核心：状态机与全部防错规则。

规则落点（对应任务要求）：
1. 版本必须先经 ``confirm_version`` 校对确认，``switch`` 只接受 confirmed 版本。
2. 回执必须同时满足：回执屏幕 == 操作屏幕、回执 op_id == 当前操作、
   操作仍处于 pending、回执版本 == 目标版本，才会把屏幕实际版本更新。
   旧操作的迟到回执一律判定 stale_terminal，绝不回滚屏幕。
3. 同一屏幕存在 pending 操作时拒绝新切换（SCREEN_BUSY）；不同屏幕互不影响；
   失败操作可凭 retry_of 单独重试，成功屏幕不会产生重试操作。
4. 每次变更原子落盘；重启后 pending / 终态操作分别保留；
   receipt_id 去重使重复回应不产生任何新记录；屏幕记录 last_confirmed_at。
"""

from __future__ import annotations

import threading
from datetime import datetime, timedelta
from typing import Any, Optional

from .store import atomic_write_json, load_or_init, new_id, now_iso

EVENT_LIMIT = 2000
AUDIT_LIMIT = 500


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str, extra: Optional[dict] = None):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.extra = extra or {}

    def to_payload(self) -> dict[str, Any]:
        payload = {"error": {"code": self.code, "message": self.message}}
        payload["error"].update(self.extra)
        return payload


class Controller:
    def __init__(self, state_path: str):
        self.state_path = state_path
        self._lock = threading.RLock()
        self.state: dict[str, Any] = load_or_init(state_path)
        self.boot_id = new_id("boot")
        self._fleet = None
        self._watchdog_thread: Optional[threading.Thread] = None
        self._watchdog_stop = threading.Event()
        self._record_boot()
        self._reconcile()
        self.persist()

    # ------------------------------------------------------------------ 基础
    def attach_fleet(self, fleet: Any) -> None:
        self._fleet = fleet

    def persist(self) -> None:
        self.state["meta"]["updated_at"] = now_iso()
        atomic_write_json(self.state_path, self.state)

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            import copy

            snap = copy.deepcopy(self.state)
        snap["boot_id"] = self.boot_id
        snap["server_time"] = now_iso()
        return snap

    def _add_event(self, event_type: str, **fields: Any) -> dict[str, Any]:
        meta = self.state["meta"]
        meta["seq"] += 1
        event = {"seq": meta["seq"], "at": now_iso(), "type": event_type, **fields}
        self.state["events"].append(event)
        if len(self.state["events"]) > EVENT_LIMIT:
            del self.state["events"][: len(self.state["events"]) - EVENT_LIMIT]
        return event

    def _add_audit(self, entry: dict[str, Any]) -> None:
        entry["at"] = now_iso()
        self.state["receipt_audit"].append(entry)
        if len(self.state["receipt_audit"]) > AUDIT_LIMIT:
            del self.state["receipt_audit"][: len(self.state["receipt_audit"]) - AUDIT_LIMIT]

    def _record_boot(self) -> None:
        self.state["meta"]["boot_count"] += 1
        self._add_event(
            "process_started",
            boot_id=self.boot_id,
            boot_count=self.state["meta"]["boot_count"],
            state_path=str(self.state_path),
        )

    def _reconcile(self) -> None:
        """重启恢复：修正屏幕 active_op_id 与操作状态的一致性。

        pending 操作原样保留（仍在等回执）；指向终态操作的 active 指针清空。
        """
        ops = self.state["operations"]
        for screen in self.state["screens"].values():
            active_id = screen.get("active_op_id")
            if active_id is None:
                continue
            op = ops.get(active_id)
            if op is None or op.get("status") != "pending":
                screen["active_op_id"] = None

    # ------------------------------------------------------------- 版本确认
    def register_version(
        self,
        version_id: str,
        name: Optional[str] = None,
        artwork: Optional[str] = None,
        checksum: Optional[str] = None,
    ) -> dict[str, Any]:
        """登记一个待校对画面（默认未确认，营业中不可切换）。"""
        if not version_id or not isinstance(version_id, str) or len(version_id) > 64:
            raise ApiError(400, "BAD_VERSION_ID", "版本 id 不能为空且长度需 <= 64")
        with self._lock:
            if version_id in self.state["versions"]:
                raise ApiError(
                    409, "VERSION_EXISTS", f"版本 {version_id} 已存在",
                    {"version_id": version_id},
                )
            ts = now_iso()
            record = {
                "id": version_id,
                "name": name or version_id,
                "artwork": artwork or f"{version_id}.png",
                "checksum": checksum,
                "confirmed": False,
                "confirmed_at": None,
                "registered_at": ts,
                "note": "已登记，等待校对确认",
            }
            self.state["versions"][version_id] = record
            self._add_event("version_registered", version_id=version_id, name=record["name"])
            self.persist()
            return dict(record)

    def confirm_version(
        self,
        version_id: str,
        name: Optional[str] = None,
        checksum: Optional[str] = None,
        artwork: Optional[str] = None,
    ) -> dict[str, Any]:
        """确认（校对通过）画面版本；确认后才允许在营业期间切换。

        对已确认版本重复调用是幂等的，只返回当前记录，不产生重复事件。
        """
        with self._lock:
            record = self.state["versions"].get(version_id)
            if record is None:
                ts = now_iso()
                record = {
                    "id": version_id,
                    "name": name or version_id,
                    "artwork": artwork or f"{version_id}.png",
                    "checksum": checksum,
                    "confirmed": True,
                    "confirmed_at": ts,
                    "registered_at": ts,
                    "note": "接口确认的校对版本",
                }
                self.state["versions"][version_id] = record
                self._add_event(
                    "version_confirmed", version_id=version_id, name=record["name"],
                    created=True,
                )
            else:
                if name:
                    record["name"] = name
                if checksum:
                    record["checksum"] = checksum
                if artwork:
                    record["artwork"] = artwork
                if not record.get("confirmed"):
                    record["confirmed"] = True
                    record["confirmed_at"] = now_iso()
                    self._add_event(
                        "version_confirmed", version_id=version_id, name=record["name"]
                    )
            self.persist()
            return dict(record)

    # ------------------------------------------------------------------ 切换
    def switch(
        self,
        screen_id: str,
        target_version: str,
        op_id: Optional[str] = None,
        retry_of: Optional[str] = None,
    ) -> dict[str, Any]:
        with self._lock:
            screen = self.state["screens"].get(screen_id)
            if screen is None:
                raise ApiError(404, "SCREEN_NOT_FOUND", f"未知屏幕: {screen_id}",
                               {"screen_id": screen_id})
            version = self.state["versions"].get(target_version)
            if version is None:
                raise ApiError(404, "VERSION_NOT_FOUND",
                               f"未知版本: {target_version}（请先登记/确认画面）",
                               {"target_version": target_version})
            if not version.get("confirmed"):
                raise ApiError(
                    409, "VERSION_NOT_CONFIRMED",
                    f"版本 {target_version} 尚未校对确认，营业中禁止切换",
                    {"target_version": target_version, "confirmed": False},
                )

            # 同屏互斥：以屏幕上的 active pending 操作为准（并防御性扫描）。
            active_id = screen.get("active_op_id")
            active_op = self.state["operations"].get(active_id) if active_id else None
            if active_op is not None and active_op.get("status") == "pending":
                raise ApiError(
                    409, "SCREEN_BUSY",
                    f"屏幕 {screen_id} 已有进行中的切换 {active_op['id']}，"
                    "需等其回执或超时后才能再次切换",
                    {"screen_id": screen_id, "active_op_id": active_op["id"]},
                )
            for op in self.state["operations"].values():
                if op["screen_id"] == screen_id and op["status"] == "pending":
                    raise ApiError(
                        409, "SCREEN_BUSY",
                        f"屏幕 {screen_id} 已有进行中的切换 {op['id']}",
                        {"screen_id": screen_id, "active_op_id": op["id"]},
                    )

            if op_id is None:
                op_id = new_id("op")
            if op_id in self.state["operations"]:
                raise ApiError(409, "OP_ID_EXISTS", f"操作 id 已存在: {op_id}",
                               {"op_id": op_id})

            retry_link: Optional[str] = None
            if retry_of:
                old = self.state["operations"].get(retry_of)
                if old is None:
                    raise ApiError(404, "RETRY_OP_NOT_FOUND", f"被重试的操作不存在: {retry_of}")
                if old["screen_id"] != screen_id:
                    raise ApiError(409, "RETRY_SCREEN_MISMATCH",
                                   "只能重试同一屏幕上的失败操作",
                                   {"retry_of": retry_of, "screen_id": screen_id})
                if old["status"] != "failed":
                    raise ApiError(
                        409, "RETRY_NOT_ALLOWED",
                        f"操作 {retry_of} 状态为 {old['status']}，只有失败操作可以重试",
                        {"retry_of": retry_of, "status": old["status"]},
                    )
                retry_link = retry_of
                old["retried_by"] = op_id

            attempt = sum(
                1 for op in self.state["operations"].values() if op["screen_id"] == screen_id
            ) + 1
            ts = now_iso()
            op = {
                "id": op_id,
                "screen_id": screen_id,
                "target_version": target_version,
                "status": "pending",  # pending=已发指令等待回执；终态见 succeeded/failed
                "attempt": attempt,
                "retry_of": retry_link,
                "created_at": ts,
                "updated_at": ts,
                "finished_at": None,
                "error": None,
                "receipts": [],
            }
            self.state["operations"][op_id] = op
            screen["active_op_id"] = op_id
            self._add_event(
                "switch_requested",
                op_id=op_id,
                screen_id=screen_id,
                target_version=target_version,
                retry_of=retry_link,
                attempt=attempt,
            )
            self.persist()

            fleet = self._fleet
        # 派发到虚拟显示端（在锁外触发模拟定时器亦可；fleet 自身有锁）。
        if fleet is not None:
            fleet.on_switch(dict(op))
        return dict(op)

    # ------------------------------------------------------------- 超时/掉线
    def mark_timeout(self, op_id: str, reason: str = "watchdog_timeout") -> dict[str, Any]:
        """看门狗/人工判定一次切换长时间无回执（显示端掉线），置为失败并释放屏幕锁。"""
        with self._lock:
            op = self.state["operations"].get(op_id)
            if op is None:
                raise ApiError(404, "OP_NOT_FOUND", f"操作不存在: {op_id}")
            if op["status"] != "pending":
                raise ApiError(
                    409, "OP_NOT_PENDING",
                    f"操作 {op_id} 当前状态为 {op['status']}，无需超时处理",
                    {"op_id": op_id, "status": op["status"]},
                )
            ts = now_iso()
            op["status"] = "failed"
            op["error"] = reason
            op["finished_at"] = ts
            op["updated_at"] = ts
            screen = self.state["screens"][op["screen_id"]]
            if screen.get("active_op_id") == op_id:
                screen["active_op_id"] = None
            self._add_event("switch_timeout", op_id=op_id,
                           screen_id=op["screen_id"], reason=reason)
            self.persist()
            return dict(op)

    def start_watchdog(self, timeout_seconds: float, interval: float = 1.0) -> None:
        """后台看门狗：把超过 timeout_seconds 仍 pending 的操作判超时。"""
        if timeout_seconds <= 0:
            return

        def _loop() -> None:
            while not self._watchdog_stop.wait(interval):
                try:
                    self._reap_once(timeout_seconds)
                except Exception as exc:  # 看门狗不能因单次异常退出
                    print(f"[watchdog] reap error: {exc}", flush=True)

        self._watchdog_thread = threading.Thread(
            target=_loop, name="switch-watchdog", daemon=True
        )
        self._watchdog_thread.start()

    def stop_watchdog(self) -> None:
        self._watchdog_stop.set()

    def _reap_once(self, timeout_seconds: float) -> None:
        cutoff = datetime.now().astimezone() - timedelta(seconds=timeout_seconds)
        with self._lock:
            for op in list(self.state["operations"].values()):
                if op["status"] != "pending":
                    continue
                try:
                    created = datetime.fromisoformat(op["created_at"])
                except ValueError:
                    continue
                if created <= cutoff:
                    self.mark_timeout_locked(op["id"], "watchdog_timeout")

    def mark_timeout_locked(self, op_id: str, reason: str) -> None:
        op = self.state["operations"][op_id]
        ts = now_iso()
        op["status"] = "failed"
        op["error"] = reason
        op["finished_at"] = ts
        op["updated_at"] = ts
        screen = self.state["screens"][op["screen_id"]]
        if screen.get("active_op_id") == op_id:
            screen["active_op_id"] = None
        self._add_event("switch_timeout", op_id=op_id,
                       screen_id=op["screen_id"], reason=reason)
        self.persist()

    # ------------------------------------------------------------------ 回执
    @staticmethod
    def _validate_receipt(receipt: dict[str, Any]) -> None:
        if not isinstance(receipt, dict):
            raise ApiError(400, "BAD_RECEIPT", "回执必须是 JSON 对象")
        if not receipt.get("screen_id"):
            raise ApiError(400, "BAD_RECEIPT", "回执缺少 screen_id")
        if not receipt.get("op_id"):
            raise ApiError(400, "BAD_RECEIPT", "回执缺少 op_id（显示端需回显切换指令 id）")
        status = receipt.get("status", "ack")
        if status not in ("ack", "ok", "error", "failed"):
            raise ApiError(400, "BAD_RECEIPT",
                           f"回执 status 必须是 ack/ok/error/failed，得到 {status!r}")

    def apply_receipt(self, receipt: dict[str, Any]) -> dict[str, Any]:
        """处理显示端回执。所有配对/防过期/幂等规则集中在这里。"""
        self._validate_receipt(receipt)
        with self._lock:
            rid = receipt.get("receipt_id") or new_id("rcpt")
            # 1) 重复回执：同一 receipt_id 已处理过 -> 直接返回，不新增任何记录。
            if rid in self.state["seen_receipts"]:
                seen = self.state["seen_receipts"][rid]
                return {
                    "applied": False,
                    "duplicate": True,
                    "receipt_id": rid,
                    "verdict": seen.get("verdict"),
                    "op_id": seen.get("op_id"),
                    "screen_id": seen.get("screen_id"),
                }

            ts = now_iso()
            screen_id = receipt["screen_id"]
            op_id = receipt["op_id"]
            status = receipt.get("status", "ack")
            op = self.state["operations"].get(op_id)

            def finish(verdict: str, *, applied: bool = False, **extra: Any) -> dict[str, Any]:
                self.state["seen_receipts"][rid] = {
                    "at": ts, "op_id": op_id, "screen_id": screen_id, "verdict": verdict,
                }
                self.persist()
                result = {
                    "applied": applied,
                    "duplicate": False,
                    "receipt_id": rid,
                    "verdict": verdict,
                    "op_id": op_id,
                    "screen_id": screen_id,
                }
                result.update(extra)
                return result

            # 2) 回执引用了不存在的操作。
            if op is None:
                self._add_audit({
                    "receipt_id": rid, "screen_id": screen_id, "op_id": op_id,
                    "version": receipt.get("version"), "verdict": "unknown_op",
                    "payload": receipt,
                })
                self._add_event("receipt_rejected", receipt_id=rid,
                                screen_id=screen_id, op_id=op_id, verdict="unknown_op")
                return finish("unknown_op")

            # 3) 回执中的屏幕必须与本次操作的屏幕对应。
            if op["screen_id"] != screen_id:
                self._add_audit({
                    "receipt_id": rid, "screen_id": screen_id, "op_id": op_id,
                    "op_screen_id": op["screen_id"],
                    "version": receipt.get("version"), "verdict": "screen_mismatch",
                    "payload": receipt,
                })
                self._add_event(
                    "receipt_screen_mismatch", receipt_id=rid,
                    receipt_screen=screen_id, op_screen=op["screen_id"], op_id=op_id,
                )
                return finish("screen_mismatch", op_status=op["status"])

            # 4) 操作已有结论（成功/失败/超时）：这是过期/迟到回应。
            #    绝不据此改动屏幕实际版本。
            if op["status"] != "pending":
                self._add_audit({
                    "receipt_id": rid, "screen_id": screen_id, "op_id": op_id,
                    "target_version": op["target_version"],
                    "version": receipt.get("version"),
                    "op_status": op["status"], "verdict": "stale_terminal",
                    "payload": receipt,
                })
                self._add_event(
                    "stale_receipt_ignored", receipt_id=rid, op_id=op_id,
                    screen_id=screen_id, op_status=op["status"],
                    receipt_version=receipt.get("version"),
                )
                return finish("stale_terminal", op_status=op["status"])

            # 5) 操作仍在等待：按回执结论推进状态机。
            entry = {
                "receipt_id": rid,
                "at": ts,
                "receipted_at": receipt.get("reported_at") or ts,
                "version": receipt.get("version"),
                "status": status,
                "message": receipt.get("message"),
            }
            op["updated_at"] = ts

            if status in ("error", "failed"):
                op["status"] = "failed"
                op["error"] = receipt.get("message") or receipt.get("error") or "display reported error"
                op["finished_at"] = ts
                op["receipts"].append(entry)
                screen = self.state["screens"][screen_id]
                if screen.get("active_op_id") == op_id:
                    screen["active_op_id"] = None
                self._add_event("switch_failed", op_id=op_id, screen_id=screen_id,
                                reason=op["error"], receipt_id=rid)
                return finish("error", op=dict(op))

            # ack：版本必须等于本次明确指定的目标版本，防止串画面。
            if receipt.get("version") != op["target_version"]:
                op["status"] = "failed"
                op["error"] = (
                    f"回执版本 {receipt.get('version')!r} 与目标版本 "
                    f"{op['target_version']!r} 不一致"
                )
                op["finished_at"] = ts
                entry["verdict"] = "version_mismatch"
                op["receipts"].append(entry)
                screen = self.state["screens"][screen_id]
                if screen.get("active_op_id") == op_id:
                    screen["active_op_id"] = None
                self._add_event("switch_version_mismatch", op_id=op_id,
                                screen_id=screen_id,
                                receipt_version=receipt.get("version"),
                                target_version=op["target_version"])
                self._add_audit({
                    "receipt_id": rid, "screen_id": screen_id, "op_id": op_id,
                    "target_version": op["target_version"],
                    "version": receipt.get("version"), "verdict": "version_mismatch",
                })
                return finish("version_mismatch", op=dict(op))

            # 唯一的成功落账路径：屏幕实际版本前进到目标版本，并记录上次确认时间。
            op["status"] = "succeeded"
            op["finished_at"] = ts
            entry["verdict"] = "applied"
            op["receipts"].append(entry)
            screen = self.state["screens"][screen_id]
            from_version = screen["actual_version"]
            screen["actual_version"] = op["target_version"]
            screen["last_confirmed_at"] = ts
            screen["active_op_id"] = None
            self._add_event(
                "switch_confirmed", op_id=op_id, screen_id=screen_id,
                receipt_id=rid, from_version=from_version,
                to_version=op["target_version"],
                last_confirmed_at=ts,
            )
            return finish(
                "applied", applied=True, op=dict(op),
                screen=dict(screen), from_version=from_version,
                last_confirmed_at=ts,
            )

    # ------------------------------------------------------------------ 查询
    def get_screen(self, screen_id: str) -> dict[str, Any]:
        with self._lock:
            screen = self.state["screens"].get(screen_id)
            if screen is None:
                raise ApiError(404, "SCREEN_NOT_FOUND", f"未知屏幕: {screen_id}")
            ops = [
                dict(op) for op in self.state["operations"].values()
                if op["screen_id"] == screen_id
            ]
            ops.sort(key=lambda o: o["created_at"])
            result = dict(screen)
            result["operations"] = ops
            return result

    def get_operation(self, op_id: str) -> dict[str, Any]:
        with self._lock:
            op = self.state["operations"].get(op_id)
            if op is None:
                raise ApiError(404, "OP_NOT_FOUND", f"操作不存在: {op_id}")
            return dict(op)

    def list_versions(self) -> list[dict[str, Any]]:
        with self._lock:
            return [dict(v) for v in sorted(self.state["versions"].values(),
                                           key=lambda v: v["id"])]
