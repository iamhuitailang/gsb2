"""凭条交接核心状态机。

凭条只有两种状态：
- held：凭条在某个柜台手里（vouchers[id]["holder"]）
- pending：一次交接进行中，实际持有者仍是交出方，直到接收方确认

一次交接的生命周期：
  send ->（pending）-> confirm：持有者变为接收方
                    \\-> withdraw：凭条回到 held，持有者不变

并发与一致性：
- 所有公开方法在同一把 RLock 内完成「校验 + 状态变更 + 事件落盘」，
  confirm 与 withdraw 同时到达时只有一个能看到 pending 并改状态，
  另一个拿到 409，不会出现两边都成功。
- 每个写请求带 request_id 做幂等：首次响应原样落盘，重复请求
  （含重启后）返回同一份结果。同一 request_id 换了请求体则报 409。
"""

from __future__ import annotations

import threading
import uuid
from dataclasses import dataclass

from .eventstore import EventStore

# 三处柜台与初始样例凭条
COUNTERS = ["counter-a", "counter-b", "counter-c"]
INITIAL_VOUCHERS = {
    "V-1001": "counter-a",
    "V-1002": "counter-a",
    "V-1003": "counter-b",
    "V-1004": "counter-c",
    "V-1005": "counter-c",
}


class HandoffError(Exception):
    """业务错误，code 对应 HTTP 状态码。"""

    def __init__(self, code: int, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass
class Pending:
    handoff_id: str
    voucher_id: str
    from_counter: str
    to_counter: str
    request_id: str

    def as_dict(self) -> dict:
        return {
            "handoff_id": self.handoff_id,
            "voucher_id": self.voucher_id,
            "from_counter": self.from_counter,
            "to_counter": self.to_counter,
            "request_id": self.request_id,
        }


def _fingerprint(operation: str, body: dict) -> str:
    """请求体指纹：同一 request_id 只允许同一操作同一参数。"""
    keys = {
        "send": ("voucher_id", "from_counter", "to_counter"),
        "confirm": ("handoff_id", "counter"),
        "withdraw": ("handoff_id", "counter"),
    }[operation]
    return operation + ":" + "|".join(str(body.get(k, "")) for k in keys)


def replay_events(events: list[dict]):
    """纯函数式重放：从事件日志重建全部状态，供服务启动和离线审计共用。"""
    vouchers: dict[str, dict] = {}
    pending: dict[str, Pending] = {}
    handoffs: dict[str, dict] = {}
    responses: dict[str, dict] = {}
    fingerprints: dict[str, str] = {}
    order: list[str] = []

    for event in events:
        etype = event["type"]
        p = event["payload"]

        if etype == "voucher-seeded":
            vouchers[p["voucher_id"]] = {
                "voucher_id": p["voucher_id"],
                "holder": p["holder"],
                "status": "held",
                "pending_handoff": None,
            }
            order.append(p["voucher_id"])

        elif etype == "handoff-sent":
            vouchers[p["voucher_id"]]["status"] = "pending"
            vouchers[p["voucher_id"]]["pending_handoff"] = p["handoff_id"]
            pending[p["voucher_id"]] = Pending(
                p["handoff_id"],
                p["voucher_id"],
                p["from_counter"],
                p["to_counter"],
                p["request_id"],
            )
            handoffs[p["handoff_id"]] = {
                "handoff_id": p["handoff_id"],
                "voucher_id": p["voucher_id"],
                "from_counter": p["from_counter"],
                "to_counter": p["to_counter"],
                "state": "pending",
                "request_id": p["request_id"],
                "sent_seq": event["seq"],
                "completed_seq": None,
            }
            responses[p["request_id"]] = p["response"]
            fingerprints[p["request_id"]] = p["fingerprint"]

        elif etype == "handoff-confirmed":
            hid = p["handoff_id"]
            h = handoffs[hid]
            voucher = vouchers[h["voucher_id"]]
            old_holder = voucher["holder"]
            voucher["holder"] = h["to_counter"]
            voucher["status"] = "held"
            voucher["pending_handoff"] = None
            pending.pop(h["voucher_id"], None)
            h.update(
                state="confirmed",
                completed_seq=event["seq"],
                old_holder=old_holder,
                new_holder=h["to_counter"],
            )
            responses[p["request_id"]] = p["response"]
            fingerprints[p["request_id"]] = p["fingerprint"]

        elif etype == "handoff-withdrawn":
            hid = p["handoff_id"]
            h = handoffs[hid]
            voucher = vouchers[h["voucher_id"]]
            voucher["status"] = "held"
            voucher["pending_handoff"] = None
            pending.pop(h["voucher_id"], None)
            h.update(state="withdrawn", completed_seq=event["seq"])
            responses[p["request_id"]] = p["response"]
            fingerprints[p["request_id"]] = p["fingerprint"]

        elif etype == "idempotent-replay":
            # 重复请求只留痕，不改变任何业务状态；响应在首次事件里已落盘
            if p["request_id"] not in responses:
                responses[p["request_id"]] = p["response"]
                fingerprints[p["request_id"]] = p["fingerprint"]

        else:  # pragma: no cover - 未知事件直接报错，防止静默吞掉
            raise ValueError(f"未知事件类型: {etype}")

    return vouchers, pending, handoffs, responses, fingerprints, order


class HandoffService:
    def __init__(self, store: EventStore):
        self.store = store
        self._lock = threading.RLock()
        events = store.read_all()
        (
            self.vouchers,
            self.pending,
            self.handoffs,
            self.responses,
            self.fingerprints,
            self._voucher_order,
        ) = replay_events(events)
        if not events:
            self._seed()

    def _seed(self):
        for voucher_id, holder in INITIAL_VOUCHERS.items():
            self.store.append(
                "voucher-seeded", {"voucher_id": voucher_id, "holder": holder}
            )
            self.vouchers[voucher_id] = {
                "voucher_id": voucher_id,
                "holder": holder,
                "status": "held",
                "pending_handoff": None,
            }
            self._voucher_order.append(voucher_id)

    # ---------- 幂等辅助 ----------

    def _check_idempotent(self, operation: str, body: dict):
        request_id = body.get("request_id")
        if not request_id:
            raise HandoffError(400, "缺少 request_id")
        fp = _fingerprint(operation, body)
        if request_id in self.responses:
            if self.fingerprints.get(request_id) != fp:
                raise HandoffError(409, "request_id 已用于不同的请求")
            # 重复到达：原样返回首次响应，并留一条痕便于核对
            self.store.append(
                "idempotent-replay",
                {
                    "request_id": request_id,
                    "operation": operation,
                    "fingerprint": fp,
                    "response": self.responses[request_id],
                },
            )
            return self.responses[request_id]
        return None

    def _remember(self, request_id: str, fp: str, response: dict) -> dict:
        self.responses[request_id] = response
        self.fingerprints[request_id] = fp
        return response

    # ---------- 写操作 ----------

    def send(self, body: dict) -> dict:
        with self._lock:
            fp = _fingerprint("send", body)
            cached = self._check_idempotent("send", body)
            if cached is not None:
                return cached

            voucher_id = body.get("voucher_id")
            sender = body.get("from_counter")
            receiver = body.get("to_counter")
            if voucher_id not in self.vouchers:
                raise HandoffError(404, f"凭条 {voucher_id} 不存在")
            if sender not in COUNTERS or receiver not in COUNTERS:
                raise HandoffError(400, "柜台不存在，可用: " + ", ".join(COUNTERS))
            if sender == receiver:
                raise HandoffError(400, "交出方和接收方不能是同一柜台")

            voucher = self.vouchers[voucher_id]
            if voucher["holder"] != sender:
                raise HandoffError(403, f"凭条 {voucher_id} 不在 {sender} 手中")
            if voucher["status"] == "pending":
                raise HandoffError(
                    409, f"凭条 {voucher_id} 已有进行中的交接，不能重复发起"
                )

            handoff_id = "H-" + uuid.uuid4().hex[:12]
            response = self._remember(
                body["request_id"],
                fp,
                {
                    "request_id": body["request_id"],
                    "handoff_id": handoff_id,
                    "voucher_id": voucher_id,
                    "from_counter": sender,
                    "to_counter": receiver,
                    "state": "pending",
                    "note": "交接已发起，等待接收方确认；在此之前实际持有者仍是交出方",
                },
            )
            self.store.append(
                "handoff-sent",
                {
                    "handoff_id": handoff_id,
                    "voucher_id": voucher_id,
                    "from_counter": sender,
                    "to_counter": receiver,
                    "request_id": body["request_id"],
                    "fingerprint": fp,
                    "response": response,
                },
            )
            voucher["status"] = "pending"
            voucher["pending_handoff"] = handoff_id
            self.pending[voucher_id] = Pending(
                handoff_id, voucher_id, sender, receiver, body["request_id"]
            )
            self.handoffs[handoff_id] = {
                "handoff_id": handoff_id,
                "voucher_id": voucher_id,
                "from_counter": sender,
                "to_counter": receiver,
                "state": "pending",
                "request_id": body["request_id"],
                "sent_seq": self.store.seq,
                "completed_seq": None,
            }
            return response

    def confirm(self, body: dict) -> dict:
        with self._lock:
            fp = _fingerprint("confirm", body)
            cached = self._check_idempotent("confirm", body)
            if cached is not None:
                return cached

            handoff_id = body.get("handoff_id")
            counter = body.get("counter")
            handoff = self.handoffs.get(handoff_id)
            if handoff is None:
                raise HandoffError(404, f"交接 {handoff_id} 不存在")
            if counter != handoff["to_counter"]:
                raise HandoffError(403, "只有指定接收方可以确认这次交接")

            voucher = self.vouchers[handoff["voucher_id"]]
            if handoff["state"] != "pending" or voucher["status"] != "pending":
                raise HandoffError(
                    409, f"交接 {handoff_id} 已结束（{handoff['state']}），不能确认"
                )

            old_holder = voucher["holder"]
            new_holder = handoff["to_counter"]
            response = self._remember(
                body["request_id"],
                fp,
                {
                    "request_id": body["request_id"],
                    "handoff_id": handoff_id,
                    "voucher_id": voucher["voucher_id"],
                    "from_counter": handoff["from_counter"],
                    "to_counter": new_holder,
                    "state": "confirmed",
                    "old_holder": old_holder,
                    "new_holder": new_holder,
                },
            )
            # 先落盘再改内存状态：崩溃重启后日志重放能得到同一结果
            self.store.append(
                "handoff-confirmed",
                {
                    "handoff_id": handoff_id,
                    "request_id": body["request_id"],
                    "fingerprint": fp,
                    "response": response,
                },
            )
            voucher["holder"] = new_holder
            voucher["status"] = "held"
            voucher["pending_handoff"] = None
            self.pending.pop(voucher["voucher_id"], None)
            handoff.update(
                state="confirmed",
                completed_seq=self.store.seq,
                old_holder=old_holder,
                new_holder=new_holder,
            )
            return response

    def withdraw(self, body: dict) -> dict:
        with self._lock:
            fp = _fingerprint("withdraw", body)
            cached = self._check_idempotent("withdraw", body)
            if cached is not None:
                return cached

            handoff_id = body.get("handoff_id")
            counter = body.get("counter")
            handoff = self.handoffs.get(handoff_id)
            if handoff is None:
                raise HandoffError(404, f"交接 {handoff_id} 不存在")
            if counter != handoff["from_counter"]:
                raise HandoffError(403, "只有交出方可以撤回这次交接")

            voucher = self.vouchers[handoff["voucher_id"]]
            if handoff["state"] != "pending" or voucher["status"] != "pending":
                raise HandoffError(
                    409, f"交接 {handoff_id} 已结束（{handoff['state']}），不能撤回"
                )

            response = self._remember(
                body["request_id"],
                fp,
                {
                    "request_id": body["request_id"],
                    "handoff_id": handoff_id,
                    "voucher_id": voucher["voucher_id"],
                    "from_counter": handoff["from_counter"],
                    "to_counter": handoff["to_counter"],
                    "state": "withdrawn",
                    "holder_unchanged": voucher["holder"],
                },
            )
            self.store.append(
                "handoff-withdrawn",
                {
                    "handoff_id": handoff_id,
                    "request_id": body["request_id"],
                    "fingerprint": fp,
                    "response": response,
                },
            )
            voucher["status"] = "held"
            voucher["pending_handoff"] = None
            self.pending.pop(voucher["voucher_id"], None)
            handoff.update(state="withdrawn", completed_seq=self.store.seq)
            return response

    # ---------- 读操作 ----------

    def list_vouchers(self) -> list[dict]:
        with self._lock:
            return [self._voucher_view(vid) for vid in self._voucher_order]

    def get_voucher(self, voucher_id: str) -> dict:
        with self._lock:
            if voucher_id not in self.vouchers:
                raise HandoffError(404, f"凭条 {voucher_id} 不存在")
            return self._voucher_view(voucher_id)

    def _voucher_view(self, voucher_id: str) -> dict:
        voucher = self.vouchers[voucher_id]
        view = dict(voucher)
        pending = self.pending.get(voucher_id)
        view["pending_handoff"] = pending.as_dict() if pending else None
        return view

    def list_pending(self) -> list[dict]:
        with self._lock:
            return [p.as_dict() for p in self.pending.values()]

    def list_handoffs(self) -> list[dict]:
        with self._lock:
            return list(self.handoffs.values())

    def get_handoff(self, handoff_id: str) -> dict:
        with self._lock:
            handoff = self.handoffs.get(handoff_id)
            if handoff is None:
                raise HandoffError(404, f"交接 {handoff_id} 不存在")
            return dict(handoff)

    def list_events(self) -> list[dict]:
        with self._lock:
            return self.store.read_all()
