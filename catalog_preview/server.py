"""本地 HTTP 接口。

路由:
* GET  /catalogs/<catalog>/previews?paper=A4&language=zh&tag=<已有识别值>
       返回单个版本的预览与识别值; 带 tag 时校验缓存是否仍可用,
       命中且可继续使用时直接返回 304(与 ETag 语义一致)。
* GET  /catalogs/<catalog>/versions
       列出该样册全部(纸型 x 语言)版本的当前状态。
* POST /catalogs/<catalog>/papers/<paper>/settings
       修改某纸型设置(只影响该纸型下的语言版本), body 为 JSON。

监听 127.0.0.1, ThreadingHTTPServer 支持并发查询。
"""

from __future__ import annotations

import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, Optional, Tuple
from urllib.parse import parse_qs, urlparse

from .errors import GenerationError, NotFoundError
from .service import PreviewService


def _json_response(handler: BaseHTTPRequestHandler, status: int,
                   payload: Dict[str, Any], extra_headers: Optional[Dict[str, str]] = None) -> None:
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Content-Length", str(len(body)))
    for key, value in (extra_headers or {}).items():
        handler.send_header(key, value)
    handler.end_headers()
    handler.wfile.write(body)


class PreviewHandler(BaseHTTPRequestHandler):
    server_version = "CatalogPreview/1.0"

    # 由 server 注入: self.server.service
    def log_message(self, fmt: str, *args: Any) -> None:  # 安静一点
        pass

    @property
    def service(self) -> PreviewService:
        return self.server.service  # type: ignore[attr-defined]

    # ------------------------------------------------------------------
    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        parts = [p for p in parsed.path.split("/") if p]
        query = {k: v[0] for k, v in parse_qs(parsed.query).items()}

        try:
            if len(parts) == 3 and parts[0] == "catalogs" and parts[2] == "previews":
                self._handle_get_preview(parts[1], query)
            elif len(parts) == 3 and parts[0] == "catalogs" and parts[2] == "versions":
                self._handle_list_versions(parts[1])
            else:
                _json_response(self, 404, {"error": "not found", "path": parsed.path})
        except NotFoundError as exc:
            _json_response(self, 404, {"error": str(exc)})
        except GenerationError as exc:
            _json_response(self, 503, {"error": str(exc), "retryable": True})
        except Exception as exc:  # 防御性兜底
            _json_response(self, 500, {"error": f"internal error: {exc}"})

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        parts = [p for p in parsed.path.split("/") if p]
        # /catalogs/<catalog>/papers/<paper>/settings
        if not (len(parts) == 5 and parts[0] == "catalogs"
                and parts[2] == "papers" and parts[4] == "settings"):
            _json_response(self, 404, {"error": "not found", "path": parsed.path})
            return
        catalog, paper = parts[1], parts[3]
        try:
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length) if length else b"{}"
            settings = json.loads(raw.decode("utf-8"))
            if not isinstance(settings, dict):
                raise ValueError("settings 必须是 JSON 对象")
            revision = self.service.update_paper_settings(catalog, paper, settings)
            _json_response(self, 200, {
                "catalog": catalog,
                "paper": paper,
                "settings_revision": revision,
                "affected": "versions under this paper only",
            })
        except NotFoundError as exc:
            _json_response(self, 404, {"error": str(exc)})
        except (ValueError, json.JSONDecodeError) as exc:
            _json_response(self, 400, {"error": f"请求体不合法: {exc}"})
        except Exception as exc:
            _json_response(self, 500, {"error": f"internal error: {exc}"})

    # ------------------------------------------------------------------
    def _handle_get_preview(self, catalog: str, query: Dict[str, str]) -> None:
        paper = query.get("paper")
        language = query.get("language")
        if not paper or not language:
            _json_response(self, 400, {"error": "必须提供 paper 和 language 查询参数"})
            return
        client_tag = query.get("tag") or self.headers.get("If-None-Match")
        result = self.service.get_preview(catalog, paper, language, client_tag)
        headers = {"ETag": result.tag}
        if result.usable:
            # 缓存内容与当前条件+内容完全一致, 无需重下载。
            self.send_response(304)
            self.send_header("ETag", result.tag)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        payload = result.to_dict()
        _json_response(self, 200, payload, headers)

    def _handle_list_versions(self, catalog: str) -> None:
        versions = self.service.list_versions(catalog)
        _json_response(self, 200, {"catalog": catalog, "versions": versions})


def build_server(host: str, port: int, data_dir: str,
                 generator: Optional[Any] = None) -> Tuple[ThreadingHTTPServer, PreviewService]:
    service = PreviewService(data_dir, generator=generator)
    httpd = ThreadingHTTPServer((host, port), PreviewHandler)
    httpd.service = service  # type: ignore[attr-defined]
    return httpd, service
