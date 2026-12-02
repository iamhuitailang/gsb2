import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.server import build_server


def three_groups():
    return [
        {"id": "jia", "name": "甲", "share": 1},
        {"id": "yi", "name": "乙", "share": 1},
        {"id": "bing", "name": "丙", "share": 1},
    ]


class ApiTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = os.path.join(self.tmp.name, "api.db")
        self.server = build_server("127.0.0.1", 0, self.db, quiet=True)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.server.store.close()
        self.thread.join(timeout=5)
        self.tmp.cleanup()

    def req(self, method, path, body=None, idem_key=None):
        url = f"http://127.0.0.1:{self.port}{path}"
        data = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {"Content-Type": "application/json"}
        if idem_key:
            headers["Idempotency-Key"] = idem_key
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        for attempt in range(3):  # 规避本地临时端口的瞬时连接抖动
            try:
                with urllib.request.urlopen(req) as resp:
                    return resp.status, json.loads(resp.read().decode("utf-8"))
            except urllib.error.HTTPError as err:
                return err.code, json.loads(err.read().decode("utf-8"))
            except urllib.error.URLError:
                if attempt == 2:
                    raise

    def test_health_and_full_lifecycle_over_http(self):
        self.assertEqual(self.req("GET", "/healthz")[0], 200)

        status, state = self.req("POST", "/batches",
                                 {"total": 10, "groups": three_groups()})
        self.assertEqual(status, 201)
        self.assertEqual([n["amount"] for n in state["plan"]], [4, 3, 3])
        bid = state["batch_id"]

        status, confirmed = self.req(
            "POST", f"/batches/{bid}/confirmations",
            {"node_path": "jia", "expected_version": 1}, idem_key="c1")
        self.assertEqual(status, 201)
        self.assertEqual(confirmed["version"], 2)

        # 同幂等键重试: 回放, 状态码 200 且标记 replayed
        status, replay = self.req(
            "POST", f"/batches/{bid}/confirmations",
            {"node_path": "jia", "expected_version": 1}, idem_key="c1")
        self.assertEqual(status, 200)
        self.assertTrue(replay["idempotent_replayed"])

        status, rec = self.req(
            "POST", f"/batches/{bid}/recompute",
            {"total": 8, "expected_version": 2}, idem_key="r8")
        self.assertEqual(status, 200)
        self.assertEqual([n["amount"] for n in rec["plan"]], [4, 2, 2])

        # 总数改到 3 -> 422 缺口, 原方案保留
        status, err = self.req(
            "POST", f"/batches/{bid}/recompute",
            {"total": 3, "expected_version": 3}, idem_key="r3")
        self.assertEqual(status, 422)
        self.assertEqual(err["error"]["gap"], 1)

        status, cur = self.req("GET", f"/batches/{bid}")
        self.assertEqual(status, 200)
        self.assertEqual(cur["total"], 8)
        self.assertEqual([n["amount"] for n in cur["plan"]], [4, 2, 2])

        # 留痕与确认记录
        status, rounds = self.req("GET", f"/batches/{bid}/rounds")
        self.assertEqual([r["action"] for r in rounds["rounds"]],
                         ["create", "confirm", "recompute", "recompute_rejected"])
        status, confs = self.req("GET", f"/batches/{bid}/confirmations")
        self.assertEqual(confs["confirmations"][0]["amount"], 4)

    def test_stale_version_conflict(self):
        _, state = self.req("POST", "/batches",
                            {"total": 10, "groups": three_groups()})
        bid = state["batch_id"]
        self.req("POST", f"/batches/{bid}/confirmations",
                 {"node_path": "jia", "expected_version": 1}, idem_key="x")
        status, err = self.req("POST", f"/batches/{bid}/recompute",
                               {"total": 8, "expected_version": 1})
        self.assertEqual(status, 409)
        self.assertEqual(err["error"]["type"], "version_conflict")

    def test_bad_requests(self):
        status, err = self.req("POST", "/batches", {"total": 10})
        self.assertEqual(status, 400)
        self.assertEqual(err["error"]["type"], "invalid_request")

        status, err = self.req("POST", "/batches",
                               {"total": 5, "groups": [{"id": "x", "share": 0}]})
        self.assertEqual(status, 400)  # 全零份额无法分非零总数

        status, err = self.req("GET", "/batches/nonexistent")
        self.assertEqual(status, 404)

    def test_concurrent_confirm_only_one_succeeds(self):
        _, state = self.req("POST", "/batches",
                            {"total": 10, "groups": three_groups()})
        bid = state["batch_id"]
        results = []

        def worker(i):
            status, _ = self.req(
                "POST", f"/batches/{bid}/confirmations",
                {"node_path": "yi", "expected_version": 1}, idem_key=f"cc-{i}")
            results.append(status)

        threads = [threading.Thread(target=worker, args=(i,)) for i in range(8)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()

        self.assertEqual(results.count(201), 1)          # 只有一次真正确认
        self.assertEqual(sum(1 for s in results if s != 201), 7)  # 其余全部失败
        _, confs = self.req("GET", f"/batches/{bid}/confirmations")
        self.assertEqual(len(confs["confirmations"]), 1)  # 没有重复扣

    def test_restart_then_query(self):
        _, state = self.req("POST", "/batches",
                            {"total": 10, "groups": three_groups()})
        bid = state["batch_id"]
        self.req("POST", f"/batches/{bid}/confirmations",
                 {"node_path": "jia", "expected_version": 1}, idem_key="k")

        # 关掉服务, 用同一数据库重启
        self.server.shutdown()
        self.server.server_close()
        self.server.store.close()
        self.thread.join(timeout=5)
        self.server = build_server("127.0.0.1", 0, self.db, quiet=True)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

        status, loaded = self.req("GET", f"/batches/{bid}")
        self.assertEqual(status, 200)
        self.assertEqual(loaded["plan"][0]["amount"], 4)
        status, confs = self.req("GET", f"/batches/{bid}/confirmations")
        self.assertEqual(confs["confirmations"][0]["amount"], 4)


if __name__ == "__main__":
    unittest.main()
