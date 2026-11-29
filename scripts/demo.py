"""固定样例演示: 复现两份补录竞争、撤回旧候选、重复确认, 并打印可核对的最终结果。

用法::

    python3 scripts/demo.py            # 用临时数据库跑一遍, 不污染本地数据
    python3 scripts/demo.py --db app/demo.sqlite3

脚本只依赖标准库与 HTTP 服务, 输出固定, 可直接对照需求逐条核对。
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile
import threading
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.server import make_server  # noqa: E402


class Client:
    def __init__(self, port: int):
        self.base = f"http://127.0.0.1:{port}"

    def call(self, method: str, path: str, body: dict[str, Any] | None = None):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(
            self.base + path, data=data, method=method,
            headers={"Content-Type": "application/json"} if data else {})
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                return resp.status, json.loads(resp.read().decode())
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read().decode())


class Live:
    """可关闭再打开的本地服务, 用于演示重启恢复。"""

    def __init__(self, db_path: str):
        self.db_path = db_path
        self.port = 0
        self.start()

    def start(self) -> None:
        self.server = make_server("127.0.0.1", 0, self.db_path)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.client = Client(self.port)

    def stop(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.server.api.store.close()
        self.thread.join(timeout=5)


def hr(title: str) -> None:
    print(f"\n{'=' * 4} {title} {'=' * 4}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--db", default="")
    args = parser.parse_args(argv)

    tmp = None
    db_path = args.db
    if not db_path:
        fd, db_path = tempfile.mkstemp(prefix="weigh-demo-", suffix=".sqlite3")
        os.close(fd)
        tmp = db_path

    live = Live(db_path)
    c = live.client
    try:
        hr("0. 固定样例: SAMPLE-A 的原始称重")
        _, full = c.call("GET", "/api/samples/SAMPLE-A/full")
        original = full["records"][0]
        print(json.dumps({k: original[k] for k in
                          ("record_id", "kind", "status", "value_g", "measured_at", "reason")},
                         ensure_ascii=False, indent=2))
        orig_id = original["record_id"]

        hr("1. 两个补录从同一记录发起 (都留档为待确认)")
        def propose(args):
            who, value, reason, ts = args
            return who, c.call("POST", "/api/samples/SAMPLE-A/supplements", {
                "revises_record_id": orig_id, "value_g": value, "measured_at": ts,
                "reason": reason, "operator": who,
            })
        with ThreadPoolExecutor(max_workers=2) as pool:
            proposals = list(pool.map(propose, [
                ("李雷", 49.97, "天平复位后复称", "2026-11-30T09:10:00Z"),
                ("韩梅", 49.95, "取样后立即复称", "2026-11-30T09:12:00Z"),
            ]))
        for who, (status, body) in proposals:
            print(f"- {who}: HTTP {status}, record_id=#{body['record_id']}, "
                  f"status={body['status']}, reason={body['reason']}")
        rid_li = proposals[0][1][1]["record_id"]
        rid_han = proposals[1][1][1]["record_id"]

        hr("2. 公开查询: 待确认值不可见, 有效值仍是原始称重")
        _, public = c.call("GET", "/api/samples/SAMPLE-A/public")
        print("有效值:", public["effective"]["value_g"],
              "| 可见记录:", [r["record_id"] for r in public["history"]])

        hr("3. 撤回李雷的旧候选 (只影响它自己)")
        status, body = c.call("POST", f"/api/records/{rid_li}/withdraw",
                              {"operator": "李雷", "note": "选错记录, 撤回"})
        print(f"撤回 #{rid_li}: HTTP {status}, status={body['record']['status']}")
        _, han = c.call("GET", f"/api/records/{rid_han}")
        print(f"韩梅的候选 #{rid_han} 仍是: {han['record']['status']}")

        hr("4. 两个人同时确认 (韩梅的候选 vs 李雷撤回后重新提交的候选)")
        _, retry = c.call("POST", "/api/samples/SAMPLE-A/supplements", {
            "revises_record_id": orig_id, "value_g": 49.97,
            "measured_at": "2026-11-30T09:20:00Z", "reason": "李雷重新提交",
            "operator": "李雷",
        })
        rid_retry = retry["record_id"]
        print(f"重新提交: record_id=#{rid_retry}, status={retry['status']}")

        barrier = threading.Barrier(2)
        def confirm(rid):
            barrier.wait()  # 两个人同时按下确认
            return rid, c.call("POST", f"/api/records/{rid}/confirm", {"operator": "班长"})
        with ThreadPoolExecutor(max_workers=2) as pool:
            confirms = list(pool.map(confirm, [rid_han, rid_retry]))
        for rid, (status, body) in confirms:
            outcome = "确认成功" if status == 201 else body.get("message", body.get("error"))
            print(f"- 确认 #{rid}: HTTP {status}, {outcome}")
        winner = next(rid for rid, (status, _) in confirms if status == 201)
        loser = rid_retry if winner == rid_han else rid_han

        hr("5. 同一请求编号重复确认 (SAMPLE-B, 不增加记录)")
        _, b_full = c.call("GET", "/api/samples/SAMPLE-B/full")
        b_orig = b_full["records"][0]["record_id"]
        _, b_sup = c.call("POST", "/api/samples/SAMPLE-B/supplements", {
            "revises_record_id": b_orig, "value_g": 50.007,
            "measured_at": "2026-11-30T10:00:00Z", "reason": "复称核对", "operator": "周宁",
        })
        _, before = c.call("GET", "/api/samples/SAMPLE-B/full")
        s1, b1 = c.call("POST", f"/api/records/{b_sup['record_id']}/confirm",
                        {"operator": "班长", "request_id": "REQ-CONFIRM-B-1"})
        s2, b2 = c.call("POST", f"/api/records/{b_sup['record_id']}/confirm",
                        {"operator": "班长", "request_id": "REQ-CONFIRM-B-1"})
        _, after = c.call("GET", "/api/samples/SAMPLE-B/full")
        print(f"首次确认: HTTP {s1}, duplicate={b1['duplicate']}")
        print(f"重复确认: HTTP {s2}, duplicate={b2['duplicate']}, already_applied={b2['already_applied']}")
        print(f"记录数 {len(before['records']) - 1} 条补录前后仍为 "
              f"{len(after['records']) - 1} 条补录, 有效记录 #{after['effective_record_id']}")

        hr("6. 最终公开查询: 有效值、测量时间、更改原因、来源历史")
        _, final = c.call("GET", "/api/samples/SAMPLE-A/public")
        print(json.dumps({
            "effective": final["effective"],
            "history": final["history"],
        }, ensure_ascii=False, indent=2))
        _, final_full = c.call("GET", "/api/samples/SAMPLE-A/full")
        print("内部留档(含公开不可见的记录):")
        for r in final_full["records"]:
            print(f"  #{r['record_id']:<2} {r['kind']:<10} {r['status']:<11} "
                  f"{r['value_g']:>7.3f} g  {r['reason'] or '原始称重'}")

        hr("7. 重启后恢复")
        live.stop()
        live.start()
        c = live.client
        _, restored = c.call("GET", "/api/samples/SAMPLE-A/public")
        _, restored_full = c.call("GET", "/api/samples/SAMPLE-A/full")
        print("重启后有效记录:", restored["effective"]["record_id"],
              "值:", restored["effective"]["value_g"],
              "原因:", restored["effective"]["reason"])
        print("重启后各记录状态:",
              {r["record_id"]: r["status"] for r in restored_full["records"]})
        print("重启后公开历史:",
              [(r["record_id"], r["value_g"], r["current"]) for r in restored["history"]])

        hr("核对清单")
        checks = {
            "同一刻只有一条有效确认": restored["effective"]["record_id"] == winner,
            "被撤回/待确认/被驳回的值均不在公开视图":
                {r["record_id"] for r in restored["history"]} == {orig_id, winner},
            "竞争败者留档为 rejected":
                next(r for r in restored_full["records"] if r["record_id"] == loser)["status"]
                == "rejected",
            "重复确认未增加记录": b2["duplicate"] is True,
        }
        for name, ok in checks.items():
            print(f"  [{'通过' if ok else '失败'}] {name}")
        return 0 if all(checks.values()) else 1
    finally:
        live.stop()
        if tmp:
            for suffix in ("", "-wal", "-shm"):
                try:
                    os.unlink(tmp + suffix)
                except OSError:
                    pass


if __name__ == "__main__":
    raise SystemExit(main())
