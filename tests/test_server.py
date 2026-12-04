"""HTTP JSON 接口的冒烟测试：在线程内启动回环服务器，用 urllib 走真实请求。

运行：python3 -m unittest tests.test_server -v
"""

from __future__ import annotations

import json
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO))

from journal_review.seed import ARTICLE_ID, seed_canonical  # noqa: E402
from journal_review.server import Handler  # noqa: E402


class ServerSmokeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.tmp = tempfile.TemporaryDirectory()
        cls.db = Path(cls.tmp.name) / "http.db"
        seed_canonical(cls.db, force=True)
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        cls.httpd.db_path = str(cls.db)  # type: ignore[attr-defined]
        cls.port = cls.httpd.server_address[1]
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.thread.join(timeout=10)
        cls.tmp.cleanup()

    def _req(self, method: str, path: str, body: dict | None = None,
             headers: dict | None = None):
        url = f"http://127.0.0.1:{self.port}{path}"
        data = None
        hdrs = dict(headers or {})
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            hdrs["Content-Type"] = "application/json; charset=utf-8"
        req = urllib.request.Request(url, data=data, headers=hdrs, method=method)
        try:
            with urllib.request.urlopen(req, timeout=15) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read().decode("utf-8"))

    def test_full_http_flow(self):
        status, root = self._req("GET", "/")
        self.assertEqual(status, 200)
        self.assertEqual(root["service"], "journal-review-local")

        status, arts = self._req("GET", "/api/articles")
        self.assertEqual(status, 200)
        self.assertTrue(any(a["article_id"] == ARTICLE_ID for a in arts))

        status, dist = self._req("POST", f"/api/articles/{ARTICLE_ID}/distribute", {})
        self.assertEqual(status, 200)
        self.assertEqual(dist["fragment_count"], 3)
        fid_p2 = next(f["fragment_id"] for f in dist["fragments"] if f["pid"] == "p2")

        status, frags = self._req("GET", "/api/fragments?article_id=" + ARTICLE_ID)
        self.assertEqual(status, 200)
        self.assertEqual(len(frags), 3)

        # 身份走 X-Demo-User 头
        status, claim = self._req(
            "POST", f"/api/fragments/{fid_p2}/claim", {},
            headers={"X-Demo-User": "arbiter-chen"},
        )
        self.assertEqual(status, 200)
        self.assertTrue(claim["accepted"])
        self.assertEqual(claim["actor"], "arbiter-chen")

        status, dec = self._req(
            "POST", f"/api/fragments/{fid_p2}/decide",
            {"submission_id": "http-test-001", "choice": "b", "rationale": "http 冒烟"},
            headers={"X-Demo-User": "arbiter-chen"},
        )
        self.assertEqual(status, 200)
        self.assertTrue(dec["accepted"])
        self.assertEqual(dec["decision"]["selected_annotation_id"], "ann-b2")

        # 并发语义在 HTTP 层同样生效：不同编号晚到 → 409 + already_decided
        status, late = self._req(
            "POST", f"/api/fragments/{fid_p2}/decide",
            {"submission_id": "http-test-002", "choice": "a"},
        )
        self.assertEqual(status, 409)
        self.assertFalse(late["accepted"])
        self.assertEqual(late["outcome"], "already_decided")
        self.assertEqual(late["decision"]["submission_id"], "http-test-001")

        # 同一提交编号重放 → 200 幂等
        status, replay = self._req(
            "POST", f"/api/fragments/{fid_p2}/decide",
            {"submission_id": "http-test-001", "choice": "b"},
        )
        self.assertEqual(status, 200)
        self.assertTrue(replay.get("idempotent_replay"))

        status, plan = self._req("GET", f"/api/articles/{ARTICLE_ID}/plan")
        self.assertEqual(status, 200)
        # p1 一致 + p4 两条 + p2 裁决 = 4 可应用；p3/p5 待裁决
        self.assertEqual(plan["counts"]["applicable"], 4)
        self.assertEqual(plan["counts"]["pending"], 2)
        p2_item = next(i for i in plan["applicable"] if i["pid"] == "p2")
        self.assertEqual(p2_item["decision_origin"], "arbiter")

        status, missing = self._req("GET", "/api/fragments/no-such-fragment")
        self.assertEqual(status, 404)
        self.assertIn("error", missing)

        # apply-plan 走 HTTP 也能生成新版本
        status, applied = self._req(
            "POST", f"/api/articles/{ARTICLE_ID}/apply-plan",
            {"actor": "http-editor"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(applied["new_version_id"], "art-autumn-v3")
        self.assertEqual(len(applied["applied"]), 4)


if __name__ == "__main__":
    unittest.main(verbosity=2)
