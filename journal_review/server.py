"""本机 HTTP JSON 接口（仅标准库，无外部登录）。

启动：

    python -m journal_review.server --db data/sample.db --port 8765

身份用请求头 ``X-Demo-User`` 指定（如 ``arbiter-chen``），缺省 ``demo-user``；
所有接口都是本机演示用途，没有鉴权与外部登录。

路由：
    GET  /                                  接口清单
    GET  /api/articles                      文章列表
    GET  /api/articles/<aid>/plan           合并计划（?target_version=）
    POST /api/articles/<aid>/distribute     重新比对分发（幂等）
    POST /api/articles/<aid>/apply-plan     应用可复用决定，生成新版本
    GET  /api/fragments?article_id=&status= 片段列表
    GET  /api/fragments/<fid>               片段详情（含两条原始意见与裁决）
    POST /api/fragments/<fid>/claim          领取  body: {"actor": "..."}（也可用头）
    POST /api/fragments/<fid>/decide        裁决    body: 见 api.submit_decision
    GET  /api/versions/<vid>                版本段落正文
"""

from __future__ import annotations

import argparse
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from . import api, domain
from .storage import Store


class Handler(BaseHTTPRequestHandler):
    server_version = "JournalReviewDemo/1.0"

    # ---- 工具 ---------------------------------------------------------
    def _store(self) -> Store:
        return Store(self.server.db_path)  # type: ignore[attr-defined]

    def _send_json(self, payload, status: int = 200) -> None:
        body = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_text(self, text: str, status: int = 200) -> None:
        body = text.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        if length == 0:
            return {}
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
        except json.JSONDecodeError as exc:
            raise ValueError(f"请求体不是合法 JSON: {exc}")
        if not isinstance(data, dict):
            raise ValueError("请求体必须是 JSON 对象")
        return data

    def _actor(self, body: dict | None = None) -> str:
        return (
            self.headers.get("X-Demo-User")
            or (body or {}).get("actor")
            or "demo-user"
        )

    def log_message(self, fmt: str, *args) -> None:  # 安静一点
        pass

    # ---- 路由 ---------------------------------------------------------
    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/") or "/"
        query = parse_qs(parsed.query)
        try:
            if path == "/":
                self._send_json({
                    "service": "journal-review-local",
                    "description": "校刊双审校分发与合并的本机演示接口（无外部登录）",
                    "endpoints": [
                        "GET /api/articles",
                        "GET /api/articles/<article_id>/plan",
                        "POST /api/articles/<article_id>/distribute",
                        "POST /api/articles/<article_id>/apply-plan",
                        "GET /api/fragments?article_id=&status=",
                        "GET /api/fragments/<fragment_id>",
                        "POST /api/fragments/<fragment_id>/claim",
                        "POST /api/fragments/<fragment_id>/decide",
                        "GET /api/versions/<version_id>",
                    ],
                    "identity_header": "X-Demo-User: reviewer-a | reviewer-b | arbiter-chen | ...",
                })
                return

            if path == "/api/articles":
                with self._store() as store:
                    self._send_json(store.list_articles())
                return

            if path.startswith("/api/articles/") and path.endswith("/plan"):
                aid = path.split("/")[3]
                target = (query.get("target_version") or [None])[0]
                with self._store() as store:
                    plan = api.build_plan(store, aid, target)
                self._send_json(plan)
                return

            if path == "/api/fragments":
                article_id = (query.get("article_id") or [None])[0]
                status = (query.get("status") or [None])[0]
                version_id = (query.get("version") or [None])[0]
                with self._store() as store:
                    data = store.list_fragments(
                        article_id=article_id, version_id=version_id, status=status
                    )
                self._send_json(data)
                return

            if path.startswith("/api/fragments/"):
                fid = path.split("/")[3]
                with self._store() as store:
                    frag = store.get_fragment(fid)
                if frag is None:
                    self._send_json({"error": f"片段不存在: {fid}"}, 404)
                else:
                    self._send_json(frag)
                return

            if path.startswith("/api/versions/"):
                vid = path.split("/")[3]
                with self._store() as store:
                    v = store.get_version(vid)
                    if v is None:
                        self._send_json({"error": f"版本不存在: {vid}"}, 404)
                    else:
                        self._send_json({"version": v, "paragraphs": store.get_paragraphs(vid)})
                return

            self._send_json({"error": f"未知路径: {path}"}, 404)
        except KeyError as exc:
            self._send_json({"error": str(exc)}, 404)
        except Exception as exc:  # 演示服务：把错误以 JSON 返回
            self._send_json({"error": f"{type(exc).__name__}: {exc}"}, 400)

    def do_POST(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/")
        try:
            body = self._read_json()
            if path.startswith("/api/articles/") and path.endswith("/distribute"):
                aid = path.split("/")[3]
                with self._store() as store:
                    result = api.distribute(store, aid)
                self._send_json(result)
                return

            if path.startswith("/api/articles/") and path.endswith("/apply-plan"):
                aid = path.split("/")[3]
                with self._store() as store:
                    result = api.apply_plan(
                        store, aid,
                        actor=self._actor(body),
                        label=body.get("label"),
                    )
                self._send_json(result)
                return

            if path.startswith("/api/fragments/") and path.endswith("/claim"):
                fid = path.split("/")[3]
                with self._store() as store:
                    result = api.claim(store, fid, self._actor(body))
                self._send_json(result, 200 if result.get("accepted") else 409)
                return

            if path.startswith("/api/fragments/") and path.endswith("/decide"):
                fid = path.split("/")[3]
                result_body = body
                with self._store() as store:
                    result = api.submit_decision(
                        store,
                        fragment_id=fid,
                        actor=self._actor(result_body),
                        submission_id=result_body["submission_id"],
                        choice=result_body.get("choice"),
                        select_annotation_id=result_body.get("select_annotation_id"),
                        custom_text=result_body.get("custom_text"),
                        rationale=result_body.get("rationale"),
                    )
                # 业务上的“已被别人决定”返回 200 + accepted:false，
                # 方便并发脚本与调用方统一处理；参数错误才是 400。
                self._send_json(result, 200 if result.get("accepted") else 409)
                return

            self._send_json({"error": f"未知路径: {path}"}, 404)
        except KeyError as exc:
            self._send_json({"error": str(exc)}, 404)
        except ValueError as exc:
            self._send_json({"error": str(exc)}, 400)
        except Exception as exc:
            self._send_json({"error": f"{type(exc).__name__}: {exc}"}, 400)


def serve(db_path: str, host: str = "127.0.0.1", port: int = 8765) -> None:
    server = ThreadingHTTPServer((host, port), Handler)
    server.db_path = db_path  # type: ignore[attr-defined]
    print(f"校刊审校接口已启动: http://{host}:{port}  (db={db_path})")
    print("按 Ctrl+C 停止。演示身份用请求头 X-Demo-User，例如 arbiter-chen。")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止。")
    finally:
        server.server_close()


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description="校刊审校本机 HTTP JSON 接口")
    p.add_argument("--db", default=api.default_db_path())
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8765)
    args = p.parse_args(argv)
    serve(args.db, args.host, args.port)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
