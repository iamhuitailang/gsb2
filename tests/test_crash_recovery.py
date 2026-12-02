"""需求 4: 送达记录写入前/后中断的启动恢复, 不重复生成记录。

tick() 对单条通知的投递失败做隔离: 故障通知留在 sending, 同批其他
通知继续处理。测试通过 service.last_failed_ids / last_error 观测故障。
"""

from notifier.service import NotificationService
from notifier.store import FileStore, SimulatedCrash


def _enqueue(service, at=2000.0):
    return service.enqueue(
        template_id="welcome",
        scheduled_at=at,
        recipient="u1",
        values={"name": "钱七", "site": "东机房", "recipient_label": "钱七"},
    )


def _restart(data_dir, clock):
    """模拟进程重启: 新建 store + service, 构造函数自动跑 recover()。"""
    new_store = FileStore(data_dir)
    new_service = NotificationService(new_store, clock)
    return new_store, new_service


def _expect_crash(service, notif_id):
    assert isinstance(service.last_error, SimulatedCrash)
    assert service.last_failed_ids == [notif_id]


def test_crash_before_record_write_redelivers_with_same_snapshot(store, clock, service, welcome_template):
    notif = _enqueue(service)
    clock.set(2000.0)

    store.crash_before_delivery_write = True
    assert service.tick() == []  # 故障被隔离, 不抛出到调用方
    _expect_crash(service, notif["id"])

    # 现场: 通知卡在 sending, 没有送达记录
    assert store.get_notification(notif["id"]).status == "sending"
    assert store.list_deliveries() == []

    # 重启: 识别出缺记录, 退回 pending 等待补投
    new_store, new_service = _restart(store.data_dir, clock)
    assert new_service.recovered_ids == [notif["id"]]
    assert new_store.get_notification(notif["id"]).status == "pending"

    # 再到点补投, 仍然使用排队时的同一份模板快照
    delivered = new_service.tick()
    assert len(delivered) == 1
    assert delivered[0]["notification_id"] == notif["id"]
    assert delivered[0]["title"] == "你好 钱七"
    assert delivered[0]["attempt"] == 2  # 崩溃前已计过一次尝试
    assert len(new_store.list_deliveries()) == 1


def test_crash_after_record_write_marks_sent_without_duplicate(store, clock, service, welcome_template):
    notif = _enqueue(service)
    clock.set(2000.0)

    store.crash_after_delivery_write = True
    assert service.tick() == []
    _expect_crash(service, notif["id"])

    # 现场: 记录已落盘, 通知还停在 sending
    assert store.get_notification(notif["id"]).status == "sending"
    existing = store.list_deliveries()
    assert len(existing) == 1
    assert existing[0].notification_id == notif["id"]

    # 重启: 记录已存在 -> 补标 sent, 不重新投递、不生成第二条记录
    new_store, new_service = _restart(store.data_dir, clock)
    assert new_store.get_notification(notif["id"]).status == "sent"
    assert new_service.tick() == []
    deliveries = new_store.list_deliveries()
    assert len(deliveries) == 1
    # 文本与崩溃前写入的完全一致
    assert deliveries[0].title == "你好 钱七"
    assert "东机房" in deliveries[0].body


def test_recovery_uses_snapshot_even_if_template_changed_while_down(store, clock, service, welcome_template):
    notif = _enqueue(service)
    clock.set(2000.0)
    store.crash_before_delivery_write = True
    service.tick()
    _expect_crash(service, notif["id"])

    # 宕机期间模板被改版
    service.save_template("welcome", title="停机改版 {{name}}", body="新文案 {{site}}")

    new_store, new_service = _restart(store.data_dir, clock)
    delivered = new_service.tick()
    assert len(delivered) == 1
    assert delivered[0]["title"] == "你好 钱七"  # 重试仍是排队时的快照


def test_repeated_restarts_keep_single_delivery(store, clock, service, welcome_template):
    """反复重启 + tick 的幂等性: 一条通知最终只有一条送达记录。"""
    notif = _enqueue(service)
    clock.set(2000.0)

    # 第一次: 落盘后崩溃
    store.crash_after_delivery_write = True
    service.tick()
    _expect_crash(service, notif["id"])

    # 重启两次, 每次都尝试 tick
    new_store = None
    for _ in range(2):
        new_store, new_service = _restart(store.data_dir, clock)
        assert new_service.tick() == []

    assert len(new_store.list_deliveries()) == 1
    assert new_store.get_notification(notif["id"]).status == "sent"

def test_mixed_crash_batch_recovers_each_notification_independently(store, clock, service, welcome_template):
    """同一轮里三条通知分别走写前崩、写后崩、正常路径, 重启后各归各位且无重复记录。"""
    n_before = _enqueue(service, at=2000.0)
    n_after = _enqueue(service, at=2001.0)
    n_ok = _enqueue(service, at=2002.0)
    clock.set(2002.0)  # 三条同时到期, 按调度顺序处理

    store.crash_before_for_notification = n_before["id"]
    store.crash_after_for_notification = n_after["id"]
    delivered = service.tick()

    # 只有第三条在本轮完整送达; 前两条以 sending 状态留给恢复
    assert [d["notification_id"] for d in delivered] == [n_ok["id"]]
    assert set(service.last_failed_ids) == {n_before["id"], n_after["id"]}

    statuses = {
        nid: store.get_notification(nid).status
        for nid in (n_before["id"], n_after["id"], n_ok["id"])
    }
    assert statuses == {
        n_before["id"]: "sending",  # 写前崩: 无记录
        n_after["id"]: "sending",   # 写后崩: 有记录
        n_ok["id"]: "sent",
    }
    assert {d.notification_id for d in store.list_deliveries()} == {
        n_after["id"], n_ok["id"],
    }

    # 重启: 第一条退 pending 后补投, 第二条凭已有记录补标 sent
    new_store, new_service = _restart(store.data_dir, clock)
    assert set(new_service.recovered_ids) == {n_before["id"], n_after["id"]}
    redelivered = new_service.tick()
    assert [d["notification_id"] for d in redelivered] == [n_before["id"]]
    assert redelivered[0]["attempt"] == 2  # 第一条重投, 尝试次数累计

    deliveries = new_store.list_deliveries()
    assert {d.notification_id for d in deliveries} == {
        n_before["id"], n_after["id"], n_ok["id"],
    }
    assert len(deliveries) == 3  # 没有任何重复记录
    for nid in (n_before["id"], n_after["id"], n_ok["id"]):
        assert new_store.get_notification(nid).status == "sent"
