"""HTTP 接口测试：起真实线程服务器，走 urllib 验证路由、状态码与 409 载荷。"""

from __future__ import annotations

import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

from film.api import make_handler
from film.service import FilmService


class ApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.db = Path(self.tmp.name) / "api.db"
        self.svc = FilmService(db_path=str(self.db))
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(self.svc))
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.port}"

    def tearDown(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=5)
        self.svc.close()
        self.tmp.cleanup()

    def request(self, method: str, path: str, body: dict | None = None):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(
            f"{self.base}{path}", data=data, method=method,
            headers={"Content-Type": "application/json"} if data else {},
        )
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                return resp.status, json.loads(resp.read().decode())
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read().decode())

    def test_console_html_served(self) -> None:
        with urllib.request.urlopen(f"{self.base}/", timeout=10) as resp:
            html = resp.read().decode()
        self.assertEqual(resp.status, 200)
        self.assertIn("缩微胶片", html)
        self.assertIn("CE-46875", html)

    def test_health_and_anchor_queries(self) -> None:
        status, health = self.request("GET", "/api/health")
        self.assertEqual(status, 200)
        self.assertEqual(health["head_batch"], "B1")

        status, f9 = self.request("GET", "/api/reels/R1/frames/9?batch=B1")
        self.assertEqual(status, 200)
        self.assertEqual(f9["page"], 3)
        self.assertEqual(f9["legacy_code"], "CZ-46875/R1/F09")

        status, f1 = self.request("GET", "/api/frame?reel=R2&frame=1&batch=B1")
        self.assertEqual(status, 200)
        self.assertEqual(f1["page"], 3)

        status, p3 = self.request("GET", "/api/books/CE-46875/pages/3?batch=B1")
        self.assertEqual(status, 200)
        self.assertEqual(p3["preferred"]["frame_label"], "R1:F09")

        status, missing = self.request("GET", "/api/missing?batch=B1")
        self.assertEqual(status, 200)
        self.assertIn("R1:F05", {r["frame_label"] for r in missing["records"]})

    def test_full_preview_confirm_conflict_over_http(self) -> None:
        ops1 = [
            {"type": "mark_frame_missing", "reel_id": "R1", "frame": 9, "reason": "判缺"},
            {"type": "set_preference", "book_id": "CE-46875", "page": 3,
             "order": ["CP-P3-R2F1", "CP-P3-R1F9"]},
        ]
        status, created = self.request("POST", "/api/corrections", {
            "submitter": "归档员·甲", "title": "场景⑤更正", "base_batch_id": "B1", "ops": ops1,
        })
        self.assertEqual(status, 201)
        cid1 = created["correction"]["correction_id"]
        self.assertEqual(created["correction"]["preview"]["affected_page_keys"], ["CE-46875:3"])

        # 预览阶段头批次仍是 B1
        _, head_p3 = self.request("GET", "/api/books/CE-46875/pages/3?batch=head")
        self.assertEqual(head_p3["preferred"]["frame_label"], "R1:F09")

        status, confirmed = self.request("POST", f"/api/corrections/{cid1}/confirm")
        self.assertEqual(status, 201)
        self.assertEqual(confirmed["batch"]["batch_id"], "B2")

        _, head_p3 = self.request("GET", "/api/books/CE-46875/pages/3?batch=head")
        self.assertEqual(head_p3["preferred"]["frame_label"], "R2:F01")
        _, b1_p3 = self.request("GET", "/api/books/CE-46875/pages/3?batch=B1")
        self.assertEqual(b1_p3["preferred"]["frame_label"], "R1:F09")

        # 第二个冲突更正（基于 B1，带自身有效改动，与 C1 同页冲突）
        ops2 = [
            {"type": "mark_frame_missing", "reel_id": "R2", "frame": 1, "reason": "相反线索"},
            {"type": "set_preference", "book_id": "CE-46875", "page": 3,
             "order": ["CP-P3-R1F9", "CP-P3-R2F1"]},
        ]
        _, created2 = self.request("POST", "/api/corrections", {
            "submitter": "归档员·乙", "title": "冲突更正", "base_batch_id": "B1", "ops": ops2,
        })
        cid2 = created2["correction"]["correction_id"]
        status, conflict = self.request("POST", f"/api/corrections/{cid2}/confirm")
        self.assertEqual(status, 409)
        self.assertEqual(conflict["error"], "conflict")
        self.assertEqual(conflict["conflict"]["overlap_pages"], ["CE-46875:3"])
        self.assertEqual(conflict["conflict"]["already_changed"][0]["batch_id"], "B2")

        _, conflicts = self.request("GET", "/api/conflicts")
        self.assertEqual(len(conflicts["conflicts"]), 1)
        self.assertEqual(conflicts["conflicts"][0]["correction_id"], cid2)

    def test_unknown_batch_404_and_bad_ops_400(self) -> None:
        status, body = self.request("GET", "/api/books/CE-46875/pages/3?batch=B99")
        self.assertEqual(status, 404)
        self.assertEqual(body["error"], "not_found")

        status, body = self.request("POST", "/api/corrections", {
            "submitter": "x", "title": "坏顺序", "base_batch_id": "B1",
            "ops": [{"type": "set_preference", "book_id": "CE-46875", "page": 3,
                     "order": ["CP-P3-R2F1"]}],
        })
        self.assertEqual(status, 400)
        self.assertEqual(body["error"], "bad_request")

    def test_route_404(self) -> None:
        status, body = self.request("GET", "/api/nope")
        self.assertEqual(status, 404)
        self.assertEqual(body["error"], "not_found")


if __name__ == "__main__":
    unittest.main(verbosity=2)
