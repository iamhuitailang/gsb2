"""需求 1: 队列与送达记录查询接口。"""


def test_list_queue_contains_scheduled_and_finished(service, welcome_template):
    n1 = service.enqueue(
        "welcome", 2000.0, "u1",
        {"name": "甲", "site": "A", "recipient_label": "甲"},
    )
    n2 = service.enqueue(
        "welcome", 3000.0, "u2",
        {"name": "乙", "site": "B", "recipient_label": "乙"},
    )

    queue = service.list_queue()
    assert [n["id"] for n in queue] == [n1["id"], n2["id"]]
    assert all(n["status"] == "pending" for n in queue)

    service.clock.set(2500.0)
    service.tick()

    queue = service.list_queue()
    statuses = {n["id"]: n["status"] for n in queue}
    assert statuses == {n1["id"]: "sent", n2["id"]: "pending"}

    deliveries = service.list_deliveries()
    assert len(deliveries) == 1
    assert deliveries[0]["notification_id"] == n1["id"]
    assert service.get_delivery(n1["id"])["body"].startswith("甲, 你的站点 A")


def test_tick_is_idempotent_after_all_sent(service, welcome_template):
    service.enqueue(
        "welcome", 2000.0, "u1",
        {"name": "甲", "site": "A", "recipient_label": "甲"},
    )
    service.clock.set(2000.0)
    assert len(service.tick()) == 1
    assert service.tick() == []
    assert service.tick() == []
    assert len(service.list_deliveries()) == 1
