"""需求 1/2: 模板保存、占位值校验、排队即快照。"""

import pytest

from notifier.service import MissingPlaceholders, TemplateNotFound


def test_save_template_auto_detects_placeholders(service):
    view = service.save_template("t1", title="标题 {{a}}", body="正文 {{a}} {{b}}")
    assert view["version"] == 1
    assert view["required_placeholders"] == ["a", "b"]

    again = service.save_template("t1", title="标题 {{a}}", body="正文 {{a}} {{b}}")
    assert again["version"] == 2  # 重复保存版本递增


def test_enqueue_requires_all_placeholders(service, welcome_template):
    with pytest.raises(MissingPlaceholders) as exc:
        service.enqueue(
            template_id="welcome",
            scheduled_at=2000.0,
            recipient="u1",
            values={"name": "张三"},  # 缺 site / recipient_label
        )
    assert set(exc.value.missing) == {"site", "recipient_label"}


def test_enqueue_unknown_template(service):
    with pytest.raises(TemplateNotFound):
        service.enqueue("nope", 2000.0, "u1", {})


def test_delivery_renders_with_given_time_and_recipient_values(service, welcome_template):
    notif = service.enqueue(
        template_id="welcome",
        scheduled_at=2000.0,
        recipient="user-42",
        values={"name": "张三", "site": "北机房", "recipient_label": "张三本人"},
    )
    assert notif["status"] == "pending"
    assert notif["scheduled_at"] == 2000.0
    assert notif["recipient"] == "user-42"

    # 未到点不发
    assert service.tick() == []

    service.clock.set(2000.0)
    delivered = service.tick()
    assert len(delivered) == 1
    record = delivered[0]
    assert record["notification_id"] == notif["id"]
    assert record["recipient"] == "user-42"
    assert record["title"] == "你好 张三"
    assert record["body"] == "张三, 你的站点 北机房 已开通, 收件人 张三本人。"
    assert record["sent_at"] == 2000.0
    assert record["attempt"] == 1


def test_template_change_does_not_affect_queued_notification(service, welcome_template):
    notif = service.enqueue(
        template_id="welcome",
        scheduled_at=3000.0,
        recipient="u1",
        values={"name": "李四", "site": "旧站点", "recipient_label": "李四"},
    )

    # 排队后修改模板文字与占位符
    service.save_template(
        "welcome",
        title="全新通知 {{name}}",
        body="模板已改版, {{name}} 请查看 {{site}} 的新功能 {{feature}}。",
    )

    service.clock.set(3000.0)
    delivered = service.tick()
    assert len(delivered) == 1
    # 发出的仍是排队那一刻的模板文本
    assert delivered[0]["title"] == "你好 李四"
    assert "已开通" in delivered[0]["body"]
    assert "新功能" not in delivered[0]["body"]

    # 通知里保留的快照是旧版本, 模板当前是新版本
    refreshed = service.get_notification(notif["id"])
    assert refreshed["snapshot"]["template_version"] == 1
    assert service.get_template("welcome")["version"] == 2


def test_new_enqueue_after_template_change_uses_new_version(service, welcome_template):
    service.save_template(
        "welcome",
        title="改版啦 {{name}}",
        body="新文案: {{name}} / {{site}} / {{recipient_label}}",
    )
    notif = service.enqueue(
        "welcome",
        scheduled_at=1500.0,
        recipient="u2",
        values={"name": "王五", "site": "南机房", "recipient_label": "王五"},
    )
    service.clock.set(1500.0)
    delivered = service.tick()
    assert delivered[0]["title"] == "改版啦 王五"
    assert delivered[0]["notification_id"] == notif["id"]
