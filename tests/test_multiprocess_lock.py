"""跨进程验证: 两个独立进程同时 tick 同一份数据, 每条通知只送达一次。

flock 是进程级锁, 线程测试覆盖不到, 这里用 subprocess 起两个真实进程。
"""

import json
import os
import subprocess
import sys
import tempfile


def _worker(data_dir: str) -> str:
    # 子进程入口: 对全部到期通知跑一轮 tick, 把送达的通知 ID 打印出来
    from notifier.clock import Clock
    from notifier.service import NotificationService
    from notifier.store import FileStore

    store = FileStore(data_dir)
    service = NotificationService(store, Clock())
    delivered = service.tick()
    return json.dumps([d["notification_id"] for d in delivered])


def test_two_processes_ticking_same_data_dir_deliver_once(tmp_path):
    data_dir = str(tmp_path / "data")
    repo_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    sys.path.insert(0, repo_root)

    from notifier.clock import Clock
    from notifier.service import NotificationService
    from notifier.store import FileStore

    # 主进程先建模板和 10 条早已到期的通知
    store = FileStore(data_dir)
    service = NotificationService(store, Clock())
    service.save_template("welcome", title="你好 {{name}}", body="{{name}} / {{site}} / {{recipient_label}}")
    ids = []
    for i in range(10):
        n = service.enqueue(
            "welcome",
            scheduled_at=1.0,  # 远在过去, 子进程一启动就到期
            recipient=f"u{i}",
            values={"name": f"用户{i}", "site": "主机房", "recipient_label": f"用户{i}"},
        )
        ids.append(n["id"])

    repo_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    worker_code = (
        "import json, sys; "
        f"sys.path.insert(0, {json.dumps(repo_root)}); "
        "from tests.test_multiprocess_lock import _worker; "
        f"print(_worker({json.dumps(data_dir)}))"
    )
    env = dict(os.environ, PYTHONPATH=repo_root)
    procs = [
        subprocess.Popen(
            [sys.executable, "-c", worker_code],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=env,
            text=True,
        )
        for _ in range(2)
    ]
    outputs = []
    for p in procs:
        stdout, stderr = p.communicate(timeout=30)
        assert p.returncode == 0, stderr
        outputs.append(set(json.loads(stdout.strip())))

    # 两个进程送达的集合互不相交, 并集恰好是全部通知 —— 没有重复也没有遗漏
    assert outputs[0].isdisjoint(outputs[1])
    assert outputs[0] | outputs[1] == set(ids)

    # 落盘记录仍是每条通知恰好一份
    fresh_store = FileStore(data_dir)
    records = fresh_store.list_deliveries()
    assert {d.notification_id for d in records} == set(ids)
    assert len(records) == 10
    for nid in ids:
        assert fresh_store.get_notification(nid).status == "sent"
