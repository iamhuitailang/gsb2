"""离线审计：只拿事件日志重建状态，核对凭条没有凭空丢失。

不依赖运行中服务的内存状态——把日志文件从头重放一遍，检查：
1. 事件 seq 连续无缺号
2. 凭条总数与初始样例一致，每张凭条都还在某个柜台手里或在途
3. 每次 confirm 记录了明确的 old_holder -> new_holder，且与凭条轨迹一致
4. 每次交接最终只落在 confirmed / withdrawn 之一，在途的仍是 pending
5. （可选）与运行中服务的当前状态逐字段比对
"""

from __future__ import annotations

from collections import Counter

from .service import COUNTERS, INITIAL_VOUCHERS, replay_events


def build_audit_report(events: list[dict], live_state: dict | None = None) -> dict:
    problems: list[str] = []

    # 1. seq 连续性
    seqs = [e["seq"] for e in events]
    if seqs != list(range(1, len(seqs) + 1)):
        problems.append("事件 seq 不连续或有缺失: " + str(seqs))

    vouchers, pending, handoffs, _responses, _fingerprints, order = replay_events(events)

    # 2. 凭条总数与初始样例一致
    seeded = [
        e["payload"]["voucher_id"]
        for e in events
        if e["type"] == "voucher-seeded"
    ]
    if sorted(seeded) != sorted(INITIAL_VOUCHERS):
        problems.append(f"初始凭条集合不符: {sorted(seeded)}")
    if set(vouchers) != set(INITIAL_VOUCHERS):
        problems.append("凭条数量发生变化，可能有凭条丢失或被凭空创建")
    for vid, holder in INITIAL_VOUCHERS.items():
        if vid not in vouchers:
            problems.append(f"凭条 {vid} 从日志中消失")
            continue
        if vouchers[vid]["holder"] not in COUNTERS:
            problems.append(f"凭条 {vid} 的持有者不是合法柜台")

    # 3. 每条 confirmed 交接的前后持有者与凭条轨迹一致
    for event in events:
        if event["type"] != "handoff-confirmed":
            continue
        p = event["payload"]
        resp = p["response"]
        h = handoffs[p["handoff_id"]]
        if h.get("old_holder") != resp["old_holder"] or h.get("new_holder") != resp[
            "new_holder"
        ]:
            problems.append(f"交接 {p['handoff_id']} 记录的前后状态不一致")
        if resp["old_holder"] == resp["new_holder"]:
            problems.append(f"交接 {p['handoff_id']} 确认前后持有者相同")

    # 4. 交接终态唯一：每条 handoff 恰好有一个终态事件
    terminal = Counter(
        e["payload"]["handoff_id"]
        for e in events
        if e["type"] in ("handoff-confirmed", "handoff-withdrawn")
    )
    for hid, count in terminal.items():
        if count != 1:
            problems.append(f"交接 {hid} 出现 {count} 次终态事件，持有者可能被改了多次")
    for hid, h in handoffs.items():
        if h["state"] == "pending" and hid not in [
            x.handoff_id for x in pending.values()
        ]:
            problems.append(f"交接 {hid} 标记 pending 但不在在途列表中")

    # 5. 在途凭条与 pending 索引互相吻合
    for vid, v in vouchers.items():
        if v["status"] == "pending" and vid not in pending:
            problems.append(f"凭条 {vid} 状态为 pending 但找不到交接记录")
        if v["status"] == "held" and vid in pending:
            problems.append(f"凭条 {vid} 已在柜持有但仍挂着在途交接")

    # 6. 可选：与运行中服务的实时状态比对
    live_match = None
    if live_state is not None:
        live_match = live_state == {
            "vouchers": {vid: dict(v) for vid, v in vouchers.items()},
            "pending": {vid: p.as_dict() for vid, p in pending.items()},
        }
        if not live_match:
            problems.append("重放状态与服务实时状态不一致")

    distribution = Counter(v["holder"] for v in vouchers.values())
    return {
        "ok": not problems,
        "problems": problems,
        "voucher_total": len(vouchers),
        "expected_total": len(INITIAL_VOUCHERS),
        "holder_distribution": dict(distribution),
        "in_flight": len(pending),
        "handoffs": {
            "total": len(handoffs),
            "confirmed": sum(1 for h in handoffs.values() if h["state"] == "confirmed"),
            "withdrawn": sum(1 for h in handoffs.values() if h["state"] == "withdrawn"),
            "pending": sum(1 for h in handoffs.values() if h["state"] == "pending"),
        },
        "event_count": len(events),
        "live_state_match": live_match,
    }
