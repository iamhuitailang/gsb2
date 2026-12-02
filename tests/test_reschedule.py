"""需求 3: 延后未开始的通知, 以及原时间执行与延后撞车时不重复生效。"""

import threading

import pytest

from notifier.service import InvalidSchedule, JobAlreadyStarted


def _enqueue(service, at=2000.0):
    return service.enqueue(
        template_id="welcome",
        scheduled_at=at,
        recipient="u1",
        values={"name": "赵六", "site": "主机房", "recipient_label": "赵六"},
    )


def test_reschedule_postpones_pending_notification(service, welcome_template):
    notif = _enqueue(service, at=2000.0)

    updated = service.reschedule(notif["id"], 3000.0)
    assert updated["scheduled_at"] == 3000.0
    assert updated["status"] == "pending"
    assert updated["history"][-1]["event"] == "rescheduled"

    # 原时间到点: 不应执行
    service.clock.set(2000.0)
    assert service.tick() == []
    assert service.get_notification(notif["id"])["status"] == "pending"
    assert service.list_deliveries() == []

    # 延后时间到点: 执行一次
    service.clock.set(3000.0)
    delivered = service.tick()
    assert len(delivered) == 1
    assert delivered[0]["notification_id"] == notif["id"]


def test_reschedule_only_allows_later_time(service, welcome_template):
    notif = _enqueue(service, at=2000.0)
    with pytest.raises(InvalidSchedule):
        service.reschedule(notif["id"], 2000.0)
    with pytest.raises(InvalidSchedule):
        service.reschedule(notif["id"], 1500.0)


def test_reschedule_refused_after_started(service, welcome_template):
    notif = _enqueue(service, at=2000.0)
    service.clock.set(2000.0)
    service.tick()
    with pytest.raises(JobAlreadyStarted):
        service.reschedule(notif["id"], 5000.0)


def test_collision_execution_and_reschedule_run_together(service, welcome_template):
    """到点 tick 与延后恰好同时发生: 无论谁先拿到锁, 都只生效一次。"""
    notif = _enqueue(service, at=2000.0)
    service.clock.set(2000.0)

    barrier = threading.Barrier(2)
    reschedule_error: list[Exception] = []

    def do_tick():
        barrier.wait()
        service.tick()

    def do_reschedule():
        barrier.wait()
        try:
            service.reschedule(notif["id"], 4000.0)
        except JobAlreadyStarted as exc:
            # 执行先拿锁: 通知已进入 sending/sent, 延后被拒, 同样合法
            reschedule_error.append(exc)

    t1 = threading.Thread(target=do_tick)
    t2 = threading.Thread(target=do_reschedule)
    t1.start()
    t2.start()
    t1.join()
    t2.join()

    final = service.get_notification(notif["id"])
    deliveries = service.list_deliveries()

    if reschedule_error:
        # 分支 A: 执行先拿锁, 原时间投递, 延后被拒
        assert final["status"] == "sent"
        assert len(deliveries) == 1
        assert deliveries[0]["notification_id"] == notif["id"]
    else:
        # 分支 B: 延后先拿锁, 原时间不投递
        assert final["status"] == "pending"
        assert final["scheduled_at"] == 4000.0
        assert deliveries == []
        # 到新时间投递且只投一次
        service.clock.set(4000.0)
        delivered = service.tick()
        assert len(delivered) == 1
        assert delivered[0]["notification_id"] == notif["id"]

    # 无论哪个分支, 再推进时间都不会产生第二条记录
    service.clock.set(9999.0)
    assert service.tick() == []
    assert len(service.list_deliveries()) == 1


def test_collision_reschedule_wins_then_delivers_once(service, welcome_template):
    """延后先拿锁的分支: 原时间不发, 新时间发且只发一次。"""
    notif = _enqueue(service, at=2000.0)

    # 在时钟到达 2000 之前完成延后
    service.reschedule(notif["id"], 3500.0)
    service.clock.set(2000.0)
    assert service.tick() == []
    assert len(service.list_deliveries()) == 0

    service.clock.set(3500.0)
    assert len(service.tick()) == 1
    # 再 tick / 再推进时间都不会重复
    service.clock.set(9999.0)
    assert service.tick() == []
    assert len(service.list_deliveries()) == 1


def test_concurrent_ticks_deliver_each_notification_once(service, welcome_template):
    """多线程同时 tick: 多条通知各投递一次, 无重复送达记录。"""
    ids = [
        _enqueue(service, at=2000.0 + i)["id"]
        for i in range(20)
    ]
    service.clock.set(5000.0)

    errors: list[Exception] = []

    def worker():
        try:
            service.tick()
        except Exception as exc:  # pragma: no cover - 失败时暴露
            errors.append(exc)

    threads = [threading.Thread(target=worker) for _ in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert errors == []
    deliveries = service.list_deliveries()
    assert sorted(d["notification_id"] for d in deliveries) == sorted(ids)
    assert len(deliveries) == 20  # 文件名即通知 ID, 不可能重复
    for nid in ids:
        assert service.get_notification(nid)["status"] == "sent"
