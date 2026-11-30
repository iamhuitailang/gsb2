"""HTTP-level tests: drive the real server over a loopback socket."""

from __future__ import annotations

import json
import os
import tempfile
import threading
import unittest
import urllib.error
import urllib.request

from app.server import ApiServer, Application
from app.store import Store


class HttpApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._tmpdir = tempfile.TemporaryDirectory()
        db_path = os.path.join(cls._tmpdir.name, "http.db")
        cls.store = Store(db_path)
        cls.server = ApiServer(("127.0.0.1", 0), Application(cls.store))
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()
        cls._tmpdir.cleanup()

    def request(self, method: str, path: str, body: dict | None = None):
        data = None
        headers = {}
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(
            f"http://127.0.0.1:{self.port}{path}",
            data=data,
            headers=headers,
            method=method,
        )
        try:
            with urllib.request.urlopen(req) as resp:
                return resp.status, json.loads(resp.read())
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read())

    def test_health(self) -> None:
        status, payload = self.request("GET", "/api/health")
        self.assertEqual(status, 200)
        self.assertEqual(payload, {"status": "ok"})

    def test_full_flow_over_http(self) -> None:
        status, group = self.request(
            "POST", "/api/groups", {"name": "http-group", "opening_minutes": 120}
        )
        self.assertEqual(status, 200, group)
        group_id = group["id"]

        status, created = self.request(
            "POST",
            f"/api/groups/{group_id}/experiments",
            {"name": "A", "estimated_minutes": 50},
        )
        self.assertEqual(status, 200, created)
        exp_id = created["experiment"]["id"]

        status, resized = self.request(
            "PATCH", f"/api/experiments/{exp_id}", {"estimated_minutes": 70}
        )
        self.assertEqual(status, 200, resized)
        self.assertEqual(resized["group"]["balance_minutes"], 50)

        status, settled = self.request(
            "POST", f"/api/experiments/{exp_id}/settle", {"actual_minutes": 40}
        )
        self.assertEqual(status, 200, settled)
        self.assertEqual(settled["group"]["balance_minutes"], 80)

        status, report = self.request("GET", f"/api/groups/{group_id}/reconcile")
        self.assertEqual(status, 200, report)
        self.assertTrue(report["balanced"])

    def test_error_mapping(self) -> None:
        status, group = self.request(
            "POST", "/api/groups", {"name": "err-group", "opening_minutes": 10}
        )
        group_id = group["id"]

        status, payload = self.request(
            "POST",
            f"/api/groups/{group_id}/experiments",
            {"name": "too-big", "estimated_minutes": 100},
        )
        self.assertEqual(status, 409)
        self.assertEqual(payload["error"]["code"], "insufficient_balance")

        status, payload = self.request("GET", "/api/groups/999999")
        self.assertEqual(status, 404)
        self.assertEqual(payload["error"]["code"], "group_not_found")

        status, payload = self.request("GET", "/api/does-not-exist")
        self.assertEqual(status, 404)
        self.assertEqual(payload["error"]["code"], "not_found")

        status, payload = self.request("DELETE", f"/api/groups/{group_id}")
        self.assertEqual(status, 405)
        self.assertEqual(payload["error"]["code"], "method_not_allowed")

    def test_malformed_json(self) -> None:
        req = urllib.request.Request(
            f"http://127.0.0.1:{self.port}/api/groups",
            data=b"{not json",
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            urllib.request.urlopen(req)
            self.fail("expected HTTPError")
        except urllib.error.HTTPError as exc:
            self.assertEqual(exc.code, 400)
            payload = json.loads(exc.read())
            self.assertEqual(payload["error"]["code"], "invalid_json")


if __name__ == "__main__":
    unittest.main()
