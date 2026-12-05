"""三台虚拟显示端。

每个虚拟屏有四种可控行为模式：
- manual ：只记录收到的切换指令，回执由外部（样例回放 / 仪表盘 / curl）推送；
- delay  ：收到指令后延迟 delay_ms 自动回成功回执（复现延迟回应）；
- error  ：延迟后回错误回执（显示端拒绝/故障）；
- offline：只记录指令、永不回应（复现中途掉线，等待看门狗超时）。

注意：模拟器本身不持有“屏幕实际版本”——实际版本以控制服务持久化状态中、
经配对校验后的回执为准，避免演示双份真相。
"""

from __future__ import annotations

import threading
from typing import Any, Optional

from .store import new_id, now_iso

MODES = ("manual", "delay", "error", "offline")


class VirtualDisplayFleet:
    def __init__(self, controller: Any):
        self.controller = controller
        self._lock = threading.RLock()
        self.screens: dict[str, dict[str, Any]] = {
            sid: {
                "screen_id": sid,
                "mode": "manual",
                "delay_ms": 0,
                "error_message": "虚拟显示端返回错误（可控样例）",
                "commands": [],
            }
            for sid in controller.state["screens"]
        }
        self._timers: list[threading.Timer] = []

    # ------------------------------------------------------------- 指令到达
    def on_switch(self, op: dict[str, Any]) -> None:
        """控制服务发起切换后调用：虚拟屏收到指令。"""
        with self._lock:
            sim = self.screens.get(op["screen_id"])
            if sim is None:
                return
            sim["commands"].append({
                "op_id": op["id"],
                "target_version": op["target_version"],
                "at": now_iso(),
            })
            mode = sim["mode"]
            delay_ms = int(sim.get("delay_ms") or 0)
            error_message = sim.get("error_message")
        if mode == "delay":
            self._schedule(delay_ms / 1000.0, lambda: self._auto_receipt(
                op, "ack", f"rcpt-auto-{op['id']}", None))
        elif mode == "error":
            self._schedule(delay_ms / 1000.0, lambda: self._auto_receipt(
                op, "error", f"rcpt-auto-{op['id']}-err", error_message))
        # manual / offline：不产生任何回执。

    def _auto_receipt(self, op: dict[str, Any], status: str,
                      receipt_id: str, message: Optional[str]) -> None:
        receipt = {
            "receipt_id": receipt_id,
            "screen_id": op["screen_id"],
            "op_id": op["id"],
            "version": op["target_version"],
            "status": status,
            "reported_at": now_iso(),
        }
        if message:
            receipt["message"] = message
        try:
            self.controller.apply_receipt(receipt)
        except Exception as exc:  # 定时器线程不能炸掉进程
            print(f"[simulator] auto receipt failed for {op['id']}: {exc}", flush=True)

    def _schedule(self, delay_seconds: float, fn) -> None:
        timer = threading.Timer(max(0.0, delay_seconds), fn)
        timer.daemon = True
        with self._lock:
            self._timers.append(timer)
        timer.start()

    # ------------------------------------------------------------- 控制接口
    def set_mode(self, screen_id: str, mode: str,
                 delay_ms: Optional[int] = None,
                 error_message: Optional[str] = None) -> dict[str, Any]:
        with self._lock:
            sim = self.screens.get(screen_id)
            if sim is None:
                raise KeyError(screen_id)
            if mode not in MODES:
                raise ValueError(f"mode 必须是 {MODES} 之一")
            sim["mode"] = mode
            if delay_ms is not None:
                sim["delay_ms"] = max(0, int(delay_ms))
            if error_message is not None:
                sim["error_message"] = error_message
            return dict(sim)

    def send_receipt(
        self,
        screen_id: str,
        op_id: Optional[str] = None,
        kind: str = "ack",
        version: Optional[str] = None,
        receipt_id: Optional[str] = None,
        delay_ms: int = 0,
        message: Optional[str] = None,
    ) -> dict[str, Any]:
        """由测试/仪表盘驱动一台虚拟屏立即或延迟回一条回执。"""
        with self.controller._lock:  # 与状态读取同一把锁，保证取到当前 active op
            if screen_id not in self.controller.state["screens"]:
                raise KeyError(screen_id)
            if op_id is None:
                active_id = self.controller.state["screens"][screen_id].get("active_op_id")
                op = self.controller.state["operations"].get(active_id) if active_id else None
                if op is None or op["status"] != "pending":
                    raise RuntimeError(f"屏幕 {screen_id} 当前没有等待回执的切换操作")
                op_id = op["id"]
                target_version = op["target_version"]
            else:
                op = self.controller.state["operations"].get(op_id)
                if op is None:
                    raise KeyError(op_id)
                if op["screen_id"] != screen_id:
                    raise ValueError("op_id 不属于该屏幕")
                target_version = op["target_version"]

        kind = kind if kind in ("ack", "error", "failed") else "ack"
        rid = receipt_id or new_id("rcpt-sim")
        receipt = {
            "receipt_id": rid,
            "screen_id": screen_id,
            "op_id": op_id,
            "version": version if version is not None else target_version,
            "status": kind,
            "reported_at": now_iso(),
        }
        if message:
            receipt["message"] = message
        elif kind in ("error", "failed"):
            with self._lock:
                receipt["message"] = self.screens[screen_id]["error_message"]

        if delay_ms and delay_ms > 0:
            self._schedule(delay_ms / 1000.0,
                           lambda: self.controller.apply_receipt(receipt))
            return {"scheduled": True, "delay_ms": delay_ms, "receipt": receipt}
        return {"scheduled": False, "result": self.controller.apply_receipt(receipt),
                "receipt": receipt}

    def fleet_snapshot(self) -> dict[str, Any]:
        with self._lock:
            return {
                "mode_legend": list(MODES),
                "screens": [dict(sim) for sim in self.screens.values()],
            }

    def reset(self) -> dict[str, Any]:
        """清空模拟器的模式与指令记录（不影响控制服务持久化状态）。"""
        with self._lock:
            for timer in self._timers:
                timer.cancel()
            self._timers.clear()
            for sim in self.screens.values():
                sim["mode"] = "manual"
                sim["delay_ms"] = 0
                sim["commands"] = []
            return self.fleet_snapshot()
