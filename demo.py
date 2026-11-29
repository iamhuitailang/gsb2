"""可控制时间的本地演示: 并发领取 / 过期重分 / 迟到确认 / 幂等退回 / 重启恢复。

用法: python3 demo.py
每个场景打印关键状态, 末尾断言全部通过才算成功。
"""

import json
import tempfile
import threading
import urllib.request
import urllib.error
from http.server import ThreadingHTTPServer
from pathlib import Path

from proofread_service import ProofreadService
from server import make_handler

LEASE = 60  # 虚拟时钟下 60 秒处理期限
PORT = 8391


def start_server(db_path):
    service = ProofreadService(db_path, lease_seconds=LEASE)
    server = ThreadingHTTPServer(("127.0.0.1", PORT), make_handler(service))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def call(method, path, body=None):
    req = urllib.request.Request(
        f"http://127.0.0.1:{PORT}{path}",
        method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={"Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req) as resp:
            return resp.status, json.loads(resp.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())


def show(title):
    print(f"\n=== {title} ===")


def show_samples():
    for s in call("GET", "/api/samples")[1]:
        extra = ""
        if s["status"] == "assigned":
            extra = f"  <- {s['proofreader']} (assignment #{s['assignment_id']}, deadline {s['deadline']:.0f})"
        print(f"  [{s['status']:9s}] #{s['id']} {s['title']} (优先级{s['priority']}){extra}")


def show_history(sample_id):
    _, d = call("GET", f"/api/samples/{sample_id}")
    print(f"  样稿 #{sample_id} 《{d['sample']['title']}》 当前: {d['sample']['status']}")
    for h in d["history"]:
        print(
            f"    assignment #{h['id']} -> {h['proofreader']}: {h['state']}"
            f"  (assigned_at {h['assigned_at']:.0f}, deadline {h['deadline']:.0f})"
        )


def main():
    db = Path(tempfile.mkdtemp()) / "demo.db"
    server = start_server(db)
    results = []

    # ---------- 场景 1: 并发领取, 同一份不会被两人同时拿走 ----------
    show("场景 1: alice/bob 并发领取 5 轮, 检查没有重复分配")
    granted, conflicts = [], []

    def race(name):
        for _ in range(5):
            code, r = call("POST", "/api/claim", {"proofreader": name})
            (granted if code == 200 else conflicts).append((name, code, r))

    threads = [threading.Thread(target=race, args=(n,)) for n in ("alice", "bob")]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    claimed_ids = [r["sample_id"] for _, _, r in granted]
    print(f"  成功 {len(granted)} 次, 冲突 {len(conflicts)} 次, 分到样稿: {claimed_ids}")
    results.append(("并发领取无重复", len(claimed_ids) == len(set(claimed_ids)) == 5))
    results.append(("失败方收到 409 可继续取", all(c == 409 for _, c, _ in conflicts)))

    # 全部领完, 全部退回, 回到干净队列
    for _, _, r in granted:
        call("POST", f"/api/samples/{r['sample_id']}/return",
             {"proofreader": r["proofreader"], "assignment_id": r["assignment_id"]})
    show_samples()

    # ---------- 场景 2: 过期重分 ----------
    show("场景 2: alice 领取后超期, bob 取走同一份")
    _, a1 = call("POST", "/api/claim", {"proofreader": "alice"})
    sid = a1["sample_id"]
    print(f"  alice 领到 #{sid} 《{a1['title']}》, deadline={a1['deadline']:.0f}")
    call("POST", "/api/clock/advance", {"seconds": LEASE + 1})
    print(f"  时钟拨到 {call('GET', '/api/clock')[1]['now']:.0f} (已过期限)")
    _, b1 = call("POST", "/api/claim", {"proofreader": "bob"})
    print(f"  bob 领到 #{b1['sample_id']} (assignment #{b1['assignment_id']})")
    results.append(("过期后回队并被重分", b1["sample_id"] == sid))

    # ---------- 场景 3: 迟到确认 ----------
    show("场景 3: alice 迟到的确认不能完成已重分的样稿")
    code, r = call("POST", f"/api/samples/{sid}/complete",
                   {"proofreader": "alice", "assignment_id": a1["assignment_id"]})
    print(f"  alice 迟到确认 -> {code} {r.get('message', '')}")
    results.append(("迟到确认被拒绝", code == 409 and r["error"] == "stale_assignment"))
    code, _ = call("POST", f"/api/samples/{sid}/complete",
                   {"proofreader": "bob", "assignment_id": b1["assignment_id"]})
    results.append(("现任持有者确认成功", code == 200))
    _, detail = call("GET", f"/api/samples/{sid}")
    results.append(("样稿最终为已确认", detail["sample"]["status"] == "confirmed"))
    show_history(sid)

    # ---------- 场景 4: 退回幂等 + 重分后旧退回不生效 ----------
    show("场景 4: 退回可重试; 重分后旧退回请求不会重复排入")
    _, c1 = call("POST", "/api/claim", {"proofreader": "alice"})
    sid2 = c1["sample_id"]
    code1, r1 = call("POST", f"/api/samples/{sid2}/return",
                     {"proofreader": "alice", "assignment_id": c1["assignment_id"]})
    code2, r2 = call("POST", f"/api/samples/{sid2}/return",
                     {"proofreader": "alice", "assignment_id": c1["assignment_id"]})
    print(f"  第一次退回 -> {code1}, 重试 -> {code2} (idempotent={r2.get('idempotent')})")
    results.append(("退回幂等", code1 == 200 and code2 == 200 and r2["idempotent"]))
    _, d1 = call("POST", "/api/claim", {"proofreader": "bob"})
    results.append(("退回后可被他人领取", d1["sample_id"] == sid2))
    code, r = call("POST", f"/api/samples/{sid2}/return",
                   {"proofreader": "alice", "assignment_id": c1["assignment_id"]})
    print(f"  alice 旧退回请求 -> {code} {r.get('message', '')}")
    results.append(("重分后旧退回被拒绝", code == 409))
    _, detail = call("GET", f"/api/samples/{sid2}")
    results.append(("样稿仍归 bob 持有", detail["sample"]["status"] == "assigned"))
    show_history(sid2)

    # ---------- 场景 5: 重启恢复 ----------
    show("场景 5: 重启服务, 有效分配与已到期分配照常识别")
    server.shutdown()
    server.server_close()
    server = start_server(db)  # 同一个 db 文件
    _, waiting = call("GET", "/api/samples?status=waiting")
    _, assigned = call("GET", "/api/samples?status=assigned")
    _, confirmed = call("GET", "/api/samples?status=confirmed")
    print(f"  重启后: waiting={len(waiting)} assigned={len(assigned)} confirmed={len(confirmed)}")
    results.append(("重启后状态完整",
                    len(waiting) == 3 and len(assigned) == 1 and len(confirmed) == 1))
    # bob 持有的分配仍有效: bob 自己确认成功
    code, _ = call("POST", f"/api/samples/{sid2}/complete",
                   {"proofreader": "bob", "assignment_id": d1["assignment_id"]})
    results.append(("重启后有效分配可确认", code == 200))
    # 再造一个过期: alice 领取后拨时钟, 重启, 应被识别为已到期并回队
    _, e1 = call("POST", "/api/claim", {"proofreader": "alice"})
    call("POST", "/api/clock/advance", {"seconds": LEASE + 1})
    server.shutdown()
    server.server_close()
    server = start_server(db)
    _, detail = call("GET", f"/api/samples/{e1['sample_id']}")
    results.append(("重启后已到期分配自动回队", detail["sample"]["status"] == "waiting"))
    show_samples()

    server.shutdown()
    server.server_close()

    # ---------- 汇总 ----------
    show("结果汇总")
    ok = True
    for name, passed in results:
        print(f"  [{'PASS' if passed else 'FAIL'}] {name}")
        ok = ok and passed
    print("\n全部通过" if ok else "\n存在失败项")
    raise SystemExit(0 if ok else 1)


if __name__ == "__main__":
    main()
