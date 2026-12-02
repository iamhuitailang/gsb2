"""虚拟场次演示: 同一批纸片只撤回一部分时如何处理。

场景对应需求第 5 条, 全程走真实 HTTP 接口:
  场次 0  10 张, 甲/乙/丙 1:1:1, 甲优先            -> 4,3,3
  场次 1  甲确认收到 4 张(锁定, 老分法留痕)
  场次 2  撤回 2 张, 总数改到 8, 仅重算乙丙        -> 甲 4, 乙 2, 丙 2
  场次 3  再撤回 5 张, 总数改到 3, 触发缺口被挡住   -> 原方案 4,2,2 保留
  场次 4  演示二级小组内部再分配

运行:  python3 demo/virtual_sessions.py
"""
import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)


def call(method, url, body=None, idem_key=None):
    headers = {"Content-Type": "application/json"}
    if idem_key:
        headers["Idempotency-Key"] = idem_key
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        return err.code, json.loads(err.read().decode("utf-8"))


def amounts(state):
    return {n["name"]: n["amount"] for n in state["plan"]}


def wait_health(base):
    for _ in range(50):
        try:
            urllib.request.urlopen(base + "/healthz", timeout=1)
            return
        except urllib.error.URLError:
            time.sleep(0.1)


def banner(title):
    print("\n" + "=" * 64)
    print(title)
    print("=" * 64)


def main():
    tmp = tempfile.mkdtemp(prefix="paper-demo-")
    db = os.path.join(tmp, "demo.db")
    port = 8765
    base = f"http://127.0.0.1:{port}"

    server = subprocess.Popen(
        [sys.executable, "-m", "app.server", "--port", str(port), "--db", db],
        cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    try:
        wait_health(base)

        groups = [
            {"id": "jia", "name": "甲", "share": 1},
            {"id": "yi", "name": "乙", "share": 1},
            {"id": "bing", "name": "丙", "share": 1},
        ]

        banner("场次 0: 首批 10 张, 甲/乙/丙 1:1:1, 约定甲优先")
        create_status, state = call("POST", base + "/batches",
                                    {"total": 10, "groups": groups})
        assert create_status == 201, f"创建批次失败 HTTP {create_status}: {state}"
        bid = state["batch_id"]
        jia = state["plan"][0]
        print(f"结果 {amounts(state)}  (甲: 整份 {jia['base']} + 补份 {jia['supplement']})")
        print("整份=floor(10/3)=3, 余 1 张按余量(三者相同)发给排序最前的甲")

        banner("场次 1: 甲确认收到 4 张(幂等键 confirm-jia, 基于 v1)")
        status, confirmed = call("POST", f"{base}/batches/{bid}/confirmations",
                                 {"node_path": "jia", "expected_version": 1},
                                 idem_key="confirm-jia")
        print(f"HTTP {status}, 当前版本 v{confirmed['version']}, 甲 confirmed="
              f"{confirmed['plan'][0]['confirmed']}")
        # 用同一幂等键重试, 证明不会重复确认/重复扣
        status2, replay = call("POST", f"{base}/batches/{bid}/confirmations",
                               {"node_path": "jia", "expected_version": 1},
                               idem_key="confirm-jia")
        print(f"同键重试 -> HTTP {status2}, idempotent_replayed="
              f"{replay['idempotent_replayed']}, 版本仍是 v{replay['version']}")

        banner("场次 2: 撤回 2 张, 总数 10 -> 8, 只重算未确认的乙/丙")
        status, rec = call("POST", f"{base}/batches/{bid}/recompute",
                           {"total": 8, "expected_version": 2}, idem_key="total-8")
        print(f"HTTP {status}, 当前版本 v{rec['version']}")
        print(f"结果 {amounts(rec)}  (甲保留 4 张锁定不动, 乙/丙重分剩余 4 张)")

        banner("场次 3: 再撤回 5 张, 总数 8 -> 3, 保留量已超过新总量")
        status, err = call("POST", f"{base}/batches/{bid}/recompute",
                           {"total": 3, "expected_version": 3}, idem_key="total-3")
        print(f"HTTP {status} {err['error']['type']}: {err['error']['message']}")
        status, current = call("GET", f"{base}/batches/{bid}")
        print(f"变更被挡, 当前仍是总数 {current['total']}, 方案 {amounts(current)}, "
              f"版本 v{current['version']}(原方案完整保留)")

        banner("场次 4: 二级小组再分配(甲内部按 2:1 再分, 子级不超父级)")
        nested = [{
            "id": "jia", "name": "甲", "share": 1,
            "children": [
                {"id": "jia-1", "name": "甲一组", "share": 2},
                {"id": "jia-2", "name": "甲二组", "share": 1},
            ],
        }, {"id": "yi", "name": "乙", "share": 1},
           {"id": "bing", "name": "丙", "share": 1}]
        _, ns = call("POST", base + "/batches", {"total": 9, "groups": nested})
        jia_node = ns["plan"][0]
        print(f"顶层 {amounts(ns)}; 甲拿到 {jia_node['amount']} 张后内部再分 -> "
              f"{ {c['name']: c['amount'] for c in jia_node['children']} }")

        banner("审计: 重启视角下按批次查询每一轮采用的数字")
        _, rounds = call("GET", f"{base}/batches/{bid}/rounds")
        for r in rounds["rounds"]:
            print(f"v{r['version']:<2} {r['action']:<18} {r['detail']}")
        _, confs = call("GET", f"{base}/batches/{bid}/confirmations")
        print("\n确认记录(每次确认采用的数字):")
        for c in confs["confirmations"]:
            print(f"  节点 {c['node_path']} 锁定 {c['amount']} 张 @v{c['version']}")

        print(f"\n演示数据库(重启后仍可查): {db}")
    finally:
        server.terminate()
        server.wait(timeout=5)


if __name__ == "__main__":
    main()
