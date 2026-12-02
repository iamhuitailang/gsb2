"""HTTP 接口集成测试: 完整示例、未校准重算、批次原子性、并发冲突、重启持久化。"""

import json
import shutil
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from datetime import date, timedelta

from ruler_api.server import ApiServer, Handler
from ruler_api.store import Store


def D(n: int) -> str:
    return (date(2026, 1, 1) + timedelta(days=n - 1)).isoformat()


class HttpClient:
    def __init__(self, port: int):
        self.base = f"http://127.0.0.1:{port}"

    def call(self, method: str, path: str, body=None):
        data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
        req = urllib.request.Request(
            self.base + path, data=data, method=method,
            headers={"Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, timeout=15) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read().decode("utf-8"))


class Harness:
    def __init__(self, db_path: str):
        self.store = Store(db_path)
        self.httpd = ApiServer(("127.0.0.1", 0), Handler, self.store)
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)

    def start(self):
        self.thread.start()

    def stop(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=5)


class ApiTestBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="ruler-test-")
        self.db = f"{self.tmp}/test.db"
        self.harness = Harness(self.db)
        self.harness.start()
        self.api = HttpClient(self.harness.port)

    def tearDown(self):
        self.harness.stop()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def restart_server(self) -> HttpClient:
        """模拟进程重启: 关掉 HTTP 服务但保留同一个 SQLite 文件, 再开新服务。"""
        self.harness.stop()
        self.harness = Harness(self.db)
        self.harness.start()
        self.api = HttpClient(self.harness.port)
        return self.api

    def seed_base_ruler(self, rid="demo"):
        st, resp = self.api.call("POST", "/api/rulers", {"id": rid, "name": "测试尺"})
        self.assertEqual(st, 201, resp)
        st, resp = self.api.call(
            "POST", f"/api/rulers/{rid}/segments",
            {"valid_from": D(1), "valid_to": D(10), "coefficient": 2, "known_on": D(1)},
        )
        self.assertEqual(st, 201, resp)
        return resp["segments"][0]["id"]


class WorkedExampleTests(ApiTestBase):
    def test_requirement_5_full_story(self):
        base_seg = self.seed_base_ruler()

        st, resp = self.api.call("POST", "/api/readings",
                                  {"ruler_id": "demo", "raw_value": 10,
                                   "measured_on": D(5), "recorded_on": D(5)})
        self.assertEqual(st, 201, resp)
        r1 = resp["reading"]["id"]

        # 第7日视图 = 20
        st, v7 = self.api.call("GET", f"/api/rulers/demo/resolve?measured_on={D(5)}&known_on={D(7)}&raw_value=10")
        self.assertEqual(st, 200)
        self.assertEqual(v7["coefficient"], 2)
        self.assertEqual(v7["value"], 20)
        self.assertEqual(v7["source_segment_id"], base_seg)

        # 第7日签发旧单 = 20
        st, resp = self.api.call("POST", f"/api/readings/{r1}/documents", {"issued_on": D(7)})
        self.assertEqual(st, 201, resp)
        doc1 = resp["document"]
        self.assertEqual(doc1["doc_no"], "DOC-20260107-0001")
        self.assertEqual(doc1["value"], 20)
        self.assertEqual(doc1["snapshot"]["used_segment"]["segment_id"], base_seg)
        self.assertEqual(doc1["snapshot"]["used_segment"]["coefficient"], "2")

        # 预览更正
        item = {"valid_from": D(4), "valid_to": D(6), "coefficient": 3, "known_on": D(8)}
        st, resp = self.api.call("POST", "/api/rulers/demo/corrections/preview",
                                 {"base_version": 1, "items": [item]})
        self.assertEqual(st, 200, resp)
        pv = resp["preview"]
        a = next(x for x in pv["affected_readings"] if x["reading_id"] == r1)
        self.assertEqual((a["before"]["value"], a["after"]["value"]), (20, 30))
        self.assertEqual(
            [(i["valid_from"], i["valid_to"], i["coefficient"]) for i in pv["after_intervals"]],
            [(D(1), D(3), 2), (D(4), D(6), 3), (D(7), D(10), 2)],
        )

        # 提交并确认
        st, resp = self.api.call("POST", "/api/rulers/demo/correction-batches",
                                 {"base_version": 1, "items": [item]})
        self.assertEqual(st, 201, resp)
        bid = resp["batch"]["id"]
        st, resp = self.api.call("POST", f"/api/correction-batches/{bid}/confirm")
        self.assertEqual(st, 200, resp)
        self.assertEqual(resp["batch"]["status"], "applied")
        self.assertEqual(resp["applied_version"], 2)

        # 历史视图不变, 新视图 = 30, 当前认可 = 30
        _, v7b = self.api.call("GET", f"/api/rulers/demo/resolve?measured_on={D(5)}&known_on={D(7)}&raw_value=10")
        _, v8 = self.api.call("GET", f"/api/rulers/demo/resolve?measured_on={D(5)}&known_on={D(8)}&raw_value=10")
        self.assertEqual((v7b["value"], v8["value"]), (20, 30))
        _, rd = self.api.call("GET", f"/api/readings/{r1}")
        self.assertEqual(rd["reading"]["interpretation"]["value"], 30)

        # 重新签发新单, 标注新旧值
        st, resp = self.api.call("POST", f"/api/readings/{r1}/documents", {"issued_on": D(8)})
        self.assertEqual(st, 201, resp)
        doc2 = resp["document"]
        self.assertEqual(doc2["doc_no"], "DOC-20260108-0002")
        self.assertEqual(doc2["value"], 30)
        self.assertEqual(doc2["reissue_of"], doc1["doc_no"])
        self.assertEqual(doc2["change"]["previous_value"], "20")
        self.assertEqual(doc2["change"]["new_value"], "30")

        # 两份单据都能按号查
        st, g1 = self.api.call("GET", f"/api/documents/{doc1['doc_no']}")
        st, g2 = self.api.call("GET", f"/api/documents/{doc2['doc_no']}")
        self.assertEqual(st, 200)
        self.assertEqual(g1["document"]["value"], 20)
        self.assertEqual(g2["document"]["value"], 30)


class UncalibratedTests(ApiTestBase):
    def test_no_scale_saves_raw_uncalibrated_then_recompute(self):
        self.seed_base_ruler()
        st, resp = self.api.call("POST", "/api/readings",
                                 {"ruler_id": "demo", "raw_value": 5, "measured_on": D(12)})
        self.assertEqual(st, 201, resp)
        rid = resp["reading"]["id"]
        self.assertEqual(resp["reading"]["interpretation"]["status"], "uncalibrated")
        self.assertEqual(resp["reading"]["interpretation"]["value"], 5)

        # 预览补刻度: 该读数属于 newly_calibrated
        item = {"valid_from": D(11), "valid_to": D(14), "coefficient": 4, "known_on": D(12)}
        st, resp = self.api.call("POST", "/api/rulers/demo/corrections/preview", {"items": [item]})
        self.assertEqual(st, 200, resp)
        a = next(x for x in resp["preview"]["affected_readings"] if x["reading_id"] == rid)
        self.assertEqual(a["change_kind"], "newly_calibrated")
        self.assertEqual(a["after"]["value"], 20)

        # 直接追加刻度后, 同一原读数重算
        st, resp = self.api.call("POST", "/api/rulers/demo/segments", item)
        self.assertEqual(st, 201, resp)
        st, rd = self.api.call("GET", f"/api/readings/{rid}")
        self.assertEqual(rd["reading"]["raw_value"], 5)
        self.assertEqual(rd["reading"]["interpretation"]["status"], "calibrated")
        self.assertEqual(rd["reading"]["interpretation"]["value"], 20)


class ConcurrentConflictTests(ApiTestBase):
    def _setup_race(self):
        self.api.call("POST", "/api/rulers", {"id": "race", "name": "并发尺"})
        self.api.call("POST", "/api/rulers/race/segments",
                      {"valid_from": D(1), "valid_to": D(10), "coefficient": 2, "known_on": D(1)})
        _, a = self.api.call("POST", "/api/rulers/race/correction-batches",
                             {"base_version": 1,
                              "items": [{"valid_from": D(4), "valid_to": D(6), "coefficient": 3, "known_on": D(8)}]})
        _, b = self.api.call("POST", "/api/rulers/race/correction-batches",
                             {"base_version": 1,
                              "items": [{"valid_from": D(5), "valid_to": D(7), "coefficient": 5, "known_on": D(9)}]})
        return a["batch"]["id"], b["batch"]["id"]

    def test_sequential_race_loser_sees_conflict_range(self):
        ba, bb = self._setup_race()
        st, ra = self.api.call("POST", f"/api/correction-batches/{ba}/confirm")
        self.assertEqual(st, 200, ra)
        st, rb = self.api.call("POST", f"/api/correction-batches/{bb}/confirm")
        self.assertEqual(st, 409, rb)
        self.assertEqual(rb["error"]["code"], "batch_conflict")
        details = rb["error"]["details"]
        self.assertEqual(details["batch"]["status"], "conflicted")
        cr = details["conflict_ranges"][0]
        self.assertEqual((cr["valid_from"], cr["valid_to"]), (D(5), D(6)))

        st, got = self.api.call("GET", f"/api/correction-batches/{bb}")
        self.assertEqual(st, 200)
        self.assertEqual(got["batch"]["status"], "conflicted")
        self.assertEqual(got["batch"]["conflict"]["conflict_ranges"][0]["valid_from"], D(5))

        # 败者刻度未生效
        _, d5 = self.api.call("GET", f"/api/rulers/race/resolve?measured_on={D(5)}&known_on={D(10)}")
        _, d7 = self.api.call("GET", f"/api/rulers/race/resolve?measured_on={D(7)}&known_on={D(10)}")
        self.assertEqual(d5["coefficient"], 3)
        self.assertEqual(d7["coefficient"], 2)

    def test_threaded_simultaneous_confirm_exactly_one_wins(self):
        ba, bb = self._setup_race()
        barrier = threading.Barrier(2)
        results = []

        def confirm(bid):
            barrier.wait()
            results.append(self.api.call("POST", f"/api/correction-batches/{bid}/confirm"))

        t1 = threading.Thread(target=confirm, args=(ba,))
        t2 = threading.Thread(target=confirm, args=(bb,))
        t1.start(); t2.start(); t1.join(timeout=20); t2.join(timeout=20)
        self.assertEqual(sorted(st for st, _ in results), [200, 409])

        statuses = {}
        for bid in (ba, bb):
            _, payload = self.api.call("GET", f"/api/correction-batches/{bid}")
            statuses[bid] = payload["batch"]["status"]
        self.assertEqual(sorted(statuses.values()), ["applied", "conflicted"])


class RestartPersistenceTests(ApiTestBase):
    def test_documents_and_batches_survive_restart(self):
        self.seed_base_ruler(rid="persist")
        _, resp = self.api.call("POST", "/api/readings",
                                {"ruler_id": "persist", "raw_value": 10, "measured_on": D(5)})
        rid = resp["reading"]["id"]
        _, doc = self.api.call("POST", f"/api/readings/{rid}/documents", {"issued_on": D(7)})
        doc_no = doc["document"]["doc_no"]

        _, batch = self.api.call("POST", "/api/rulers/persist/correction-batches",
                                 {"base_version": 1,
                                  "items": [{"valid_from": D(4), "valid_to": D(6),
                                             "coefficient": 3, "known_on": D(8)}]})
        bid = batch["batch"]["id"]
        st, _ = self.api.call("POST", f"/api/correction-batches/{bid}/confirm")
        self.assertEqual(st, 200)

        # 重启(新进程语义: 重新打开同一个 SQLite 文件)
        api2 = self.restart_server()

        st, got_doc = api2.call("GET", f"/api/documents/{doc_no}")
        self.assertEqual(st, 200)
        self.assertEqual(got_doc["document"]["value"], 20)
        self.assertEqual(got_doc["document"]["snapshot"]["used_segment"]["coefficient"], "2")

        st, got_batch = api2.call("GET", f"/api/correction-batches/{bid}")
        self.assertEqual(st, 200)
        self.assertEqual(got_batch["batch"]["status"], "applied")

        st, got_reading = api2.call("GET", f"/api/readings/{rid}")
        self.assertEqual(st, 200)
        self.assertEqual(got_reading["reading"]["interpretation"]["value"], 30)

        st, rulers = api2.call("GET", "/api/rulers")
        self.assertTrue(any(r["id"] == "persist" and r["version"] == 2 for r in rulers["rulers"]))


class ValidationTests(ApiTestBase):
    def test_validation_and_not_found(self):
        st, resp = self.api.call("POST", "/api/rulers", {"id": "BAD ID!", "name": "x"})
        self.assertEqual(st, 400, resp)

        st, resp = self.api.call("POST", "/api/rulers", {"name": "ok"})
        self.assertEqual(st, 201, resp)
        rid = resp["ruler"]["id"]

        st, resp = self.api.call("GET", f"/api/rulers/{rid}/resolve?known_on={D(1)}")
        self.assertEqual(st, 400)  # 缺 measured_on

        st, resp = self.api.call("GET", "/api/rulers/nope/resolve?measured_on=2026-01-05")
        self.assertEqual(st, 404)

        st, resp = self.api.call("POST", f"/api/rulers/{rid}/corrections/preview", {"items": []})
        self.assertEqual(st, 400)

        st, resp = self.api.call("POST", "/api/rulers/" + rid + "/segments",
                                 {"valid_from": D(9), "valid_to": D(1), "coefficient": 2})
        self.assertEqual(st, 400)

        st, resp = self.api.call("GET", "/api/readings/rd_does_not_exist")
        self.assertEqual(st, 404)

        st, resp = self.api.call("GET", "/api/unknown/path")
        self.assertEqual(st, 404)

    def test_bad_json_body(self):
        # 直接发非法 JSON
        import urllib.request
        req = urllib.request.Request(
            f"{self.api.base}/api/rulers", data=b"{not json", method="POST",
            headers={"Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                self.fail(f"应当 400, 实际 {r.status}")
        except urllib.error.HTTPError as e:
            self.assertEqual(e.code, 400)


if __name__ == "__main__":
    unittest.main()
