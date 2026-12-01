"""固定用例 —— HTTP 接口端到端。

用真实的 ThreadingHTTPServer + http.client 走完整网络栈, 覆盖:
* 两纸型 x 两语言样例的返回与识别值;
* 304 缓存命中 / 200 不命中;
* 改纸型设置后只有该纸型版本变化;
* 生成失败返回 503 且可重试;
* 重启进程后有效版本仍可查询。
"""

from __future__ import annotations

import http.client
import json
import tempfile
import threading
import time
import unittest
from http.server import ThreadingHTTPServer
from typing import Any, Dict, List
from urllib.parse import urlencode

from tests import _bootstrap  # noqa: F401  导入即完成 sys.path 引导

from catalog_preview.errors import GenerationError
from catalog_preview.server import PreviewHandler, build_server


class FailingOnceGenerator:
    def __init__(self) -> None:
        self.fail_remaining = 0
        self.calls = 0
        self._lock = threading.Lock()

    def arm(self, times: int = 1) -> None:
        self.fail_remaining = times

    def generate(self, catalog: str, paper: str, language: str,
                 settings: Dict[str, object], revision: int) -> str:
        with self._lock:
            self.calls += 1
            fail = self.fail_remaining > 0
            if fail:
                self.fail_remaining -= 1
        if fail:
            raise GenerationError("HTTP 用例注入故障")
        return (
            f"catalog={catalog}\npaper={paper}\nlanguage={language}\n"
            f"margin_mm={settings.get('margin_mm')}\nrevision={revision}\n"
        )


class HttpTestCase(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.httpd, self.service = build_server(
            "127.0.0.1", 0, self._tmp.name,
        )
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        self.service.seed_catalog("C001")

    def tearDown(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=5)
        self._tmp.cleanup()

    def _request(self, method: str, path: str,
                 body: Any = None, headers: Dict[str, str] | None = None
                 ) -> tuple[int, Dict[str, str], bytes]:
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            payload = None
            hdrs = dict(headers or {})
            if body is not None:
                payload = json.dumps(body).encode("utf-8")
                hdrs["Content-Type"] = "application/json"
            conn.request(method, path, body=payload, headers=hdrs)
            resp = conn.getresponse()
            data = resp.read()
            return resp.status, dict(resp.getheaders()), data
        finally:
            conn.close()

    def _get_json(self, path: str) -> Dict[str, Any]:
        status, _, raw = self._request("GET", path)
        self.assertEqual(status, 200, raw)
        return json.loads(raw.decode("utf-8"))

    # ------------------------------------------------------------------
    def test_four_sample_versions(self) -> None:
        """两种纸型 x 两种语言各返回预览和识别值, 且两两不同。"""
        tags: Dict[tuple, str] = {}
        for paper in ("A4", "A3"):
            for language in ("zh", "en"):
                qs = urlencode({"paper": paper, "language": language})
                payload = self._get_json(f"/catalogs/C001/previews?{qs}")
                self.assertEqual(payload["paper"], paper)
                self.assertEqual(payload["language"], language)
                self.assertFalse(payload["usable"])
                self.assertEqual(len(payload["tag"]), 64)  # sha256 hex
                self.assertTrue(payload["content"])
                tags[(paper, language)] = payload["tag"]
        self.assertEqual(len(set(tags.values())), 4)

        listing = self._get_json("/catalogs/C001/versions")["versions"]
        self.assertEqual(len(listing), 4)
        self.assertTrue(all(v["ready"] and not v["stale"] for v in listing))

    def test_304_hit_and_200_miss(self) -> None:
        qs = urlencode({"paper": "A4", "language": "zh"})
        first = self._get_json(f"/catalogs/C001/previews?{qs}")
        tag = first["tag"]

        # 查询参数带已有识别值 -> 304。
        qs_hit = urlencode({"paper": "A4", "language": "zh", "tag": tag})
        status, headers, raw = self._request("GET", f"/catalogs/C001/previews?{qs_hit}")
        self.assertEqual(status, 304)
        self.assertEqual(raw, b"")
        self.assertEqual(headers["ETag"], tag)

        # If-None-Match 头同样生效。
        status, headers, _ = self._request(
            "GET", f"/catalogs/C001/previews?{qs}",
            headers={"If-None-Match": tag},
        )
        self.assertEqual(status, 304)

        # 错误识别值 -> 200, usable=False。
        qs_miss = urlencode({"paper": "A4", "language": "zh", "tag": "wrong"})
        status, _, raw = self._request("GET", f"/catalogs/C001/previews?{qs_miss}")
        self.assertEqual(status, 200)
        payload = json.loads(raw.decode("utf-8"))
        self.assertFalse(payload["usable"])
        self.assertEqual(payload["tag"], tag)

    def test_cross_language_tag_rejected_over_http(self) -> None:
        zh = self._get_json(
            "/catalogs/C001/previews?" + urlencode({"paper": "A4", "language": "zh"})
        )
        qs = urlencode({"paper": "A4", "language": "en", "tag": zh["tag"]})
        status, _, raw = self._request("GET", f"/catalogs/C001/previews?{qs}")
        self.assertEqual(status, 200)  # 不是 304
        payload = json.loads(raw.decode("utf-8"))
        self.assertFalse(payload["usable"])
        self.assertNotEqual(payload["tag"], zh["tag"])

    def test_settings_change_only_affects_target_paper(self) -> None:
        a4_before = self._get_json(
            "/catalogs/C001/previews?" + urlencode({"paper": "A4", "language": "zh"})
        )
        a3_before = self._get_json(
            "/catalogs/C001/previews?" + urlencode({"paper": "A3", "language": "en"})
        )

        status, _, raw = self._request(
            "POST", "/catalogs/C001/papers/A4/settings",
            body={"orientation": "portrait", "margin_mm": 55, "line_spacing": 2.2},
        )
        self.assertEqual(status, 200, raw)
        revision = json.loads(raw)["settings_revision"]

        a4_after = self._get_json(
            "/catalogs/C001/previews?" + urlencode({"paper": "A4", "language": "zh"})
        )
        self.assertNotEqual(a4_after["tag"], a4_before["tag"])
        self.assertEqual(a4_after["settings_revision"], revision)

        # A3 旧 tag 依然 304。
        status, _, _ = self._request(
            "GET",
            "/catalogs/C001/previews?" + urlencode(
                {"paper": "A3", "language": "en", "tag": a3_before["tag"]}
            ),
        )
        self.assertEqual(status, 304)

    def test_failed_regeneration_returns_503_and_retry_works(self) -> None:
        # 换成带故障注入的服务实例。
        self.httpd.shutdown()
        self.thread.join(timeout=5)
        self.httpd.server_close()

        failing = FailingOnceGenerator()
        self.httpd = ThreadingHTTPServer(
            ("127.0.0.1", 0), PreviewHandler,
        )
        self.port = self.httpd.server_address[1]
        # 复用同一数据目录, 已生成的 4 个版本仍然有效。
        from catalog_preview.service import PreviewService
        service = PreviewService(self._tmp.name, generator=failing)
        self.httpd.service = service  # type: ignore[attr-defined]
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

        # 改 A3 设置让其失效, 然后注入一次失败。
        status, _, _ = self._request(
            "POST", "/catalogs/C001/papers/A3/settings",
            body={"orientation": "landscape", "margin_mm": 70, "line_spacing": 1.9},
        )
        self.assertEqual(status, 200)
        failing.arm(1)

        qs = urlencode({"paper": "A3", "language": "en"})
        status, _, raw = self._request("GET", f"/catalogs/C001/previews?{qs}")
        self.assertEqual(status, 503)
        self.assertTrue(json.loads(raw)["retryable"])

        # 重试成功。
        payload = self._get_json(f"/catalogs/C001/previews?{qs}")
        self.assertEqual(payload["settings_revision"], 2)
        self.assertEqual(len(payload["tag"]), 64)

    def test_restart_process_serves_persisted_versions(self) -> None:
        first = self._get_json(
            "/catalogs/C001/previews?" + urlencode({"paper": "A4", "language": "zh"})
        )
        data_dir = self._tmp.name
        tag = first["tag"]
        content = first["content"]

        # 完全关掉旧 server, 用同一目录起一个新进程级实例。
        self.httpd.shutdown()
        self.thread.join(timeout=5)
        self.httpd.server_close()
        self.httpd, _ = build_server("127.0.0.1", 0, data_dir)
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        time.sleep(0.1)

        qs = urlencode({"paper": "A4", "language": "zh", "tag": tag})
        status, headers, _ = self._request("GET", f"/catalogs/C001/previews?{qs}")
        self.assertEqual(status, 304)
        self.assertEqual(headers["ETag"], tag)

        qs2 = urlencode({"paper": "A4", "language": "zh"})
        payload = self._get_json(f"/catalogs/C001/previews?{qs2}")
        self.assertEqual(payload["content"], content)

    def test_bad_requests(self) -> None:
        status, _, _ = self._request(
            "GET", "/catalogs/C001/previews?paper=A4",  # 缺 language
        )
        self.assertEqual(status, 400)
        status, _, _ = self._request(
            "GET", "/catalogs/NOPE/previews?paper=A4&language=zh",
        )
        self.assertEqual(status, 404)
        status, _, _ = self._request("GET", "/nonsense")
        self.assertEqual(status, 404)


if __name__ == "__main__":
    unittest.main(verbosity=2)
