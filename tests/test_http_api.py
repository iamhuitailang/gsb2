"""需求 1/5: 通过本地 HTTP 接口走一遍完整流程(无外部消息服务)。"""

import json
import urllib.request

import pytest

from notifier.server import build_server


class Client:
    def __init__(self, base_url: str):
        self.base_url = base_url

    def request(self, method: str, path: str, payload: dict | None = None):
        data = None
        headers = {"Content-Type": "application/json"}
        if payload is not None:
            data = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(
            self.base_url + path, data=data, headers=headers, method=method
        )
        try:
            with urllib.request.urlopen(req) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read().decode("utf-8"))


@pytest.fixture
def http_client(tmp_path):
    httpd = build_server(str(tmp_path / "data"), host="127.0.0.1", port=0)
    port = httpd.server_address[1]
    import threading

    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        yield Client(f"http://127.0.0.1:{port}")
    finally:
        httpd.shutdown()
        httpd.server_close()


def test_full_workflow_over_http(http_client):
    c = http_client

    status, body = c.request("GET", "/health")
    assert status == 200 and body["ok"] is True

    # 保存模板
    status, tpl = c.request("POST", "/templates", {
        "id": "welcome",
        "title": "你好 {{name}}",
        "body": "{{name}} 欢迎加入 {{site}}",
    })
    assert status == 200 and tpl["required_placeholders"] == ["name", "site"]

    # 缺占位值被拒
    status, err = c.request("POST", "/notifications", {
        "template_id": "welcome",
        "scheduled_at": 5000.0,
        "recipient": "u1",
        "values": {"name": "张三"},
    })
    assert status == 400 and "site" in err["error"]

    # 排队
    status, notif = c.request("POST", "/notifications", {
        "template_id": "welcome",
        "scheduled_at": 5000.0,
        "recipient": "u1",
        "values": {"name": "张三", "site": "北机房"},
    })
    assert status == 200 and notif["status"] == "pending"
    notif_id = notif["id"]

    # 模板改版不影响已排队通知
    c.request("POST", "/templates", {
        "id": "welcome",
        "title": "改版 {{name}}",
        "body": "新文案 {{site}} {{name}}",
    })

    # 延后再到点
    status, moved = c.request("POST", f"/notifications/{notif_id}/reschedule", {
        "scheduled_at": 6000.0,
    })
    assert status == 200 and moved["scheduled_at"] == 6000.0

    # tick 用真实系统时钟, 调度时刻已远在过去, 因此立即到期
    status, tick_body = c.request("POST", "/tick", {})
    assert status == 200
    assert len(tick_body["delivered"]) == 1
    record = tick_body["delivered"][0]
    assert record["title"] == "你好 张三"          # 旧快照文本
    assert record["body"] == "张三 欢迎加入 北机房"

    status, queue = c.request("GET", "/notifications")
    assert status == 200 and queue[0]["status"] == "sent"

    status, deliveries = c.request("GET", "/deliveries")
    assert status == 200 and len(deliveries) == 1

    status, one = c.request("GET", f"/deliveries/{notif_id}")
    assert status == 200 and one["recipient"] == "u1"

    # 再 tick 不重复
    status, tick_body = c.request("POST", "/tick", {})
    assert tick_body == {"delivered": []}
    status, deliveries = c.request("GET", "/deliveries")
    assert len(deliveries) == 1


def test_http_404s_and_validation(http_client):
    c = http_client
    status, _ = c.request("GET", "/templates/missing")
    assert status == 404

    status, _ = c.request("POST", "/notifications", {
        "template_id": "welcome", "recipient": "u1",  # 缺 scheduled_at
    })
    assert status == 400
