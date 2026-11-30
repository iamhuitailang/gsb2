"""Small JSON-over-HTTP API for the laboratory minute accounting store.

Run with ``python -m app.server`` (see ``python -m app.server --help``).
Only the Python standard library is used so the service runs offline.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable, Optional
from urllib.parse import parse_qs, urlsplit

from .store import ApiError, Store

MAX_BODY_BYTES = 1_000_000

Handler = Callable[..., Any]


class Application:
    """Method + path routing on top of :class:`app.store.Store`."""

    def __init__(self, store: Store) -> None:
        self.store = store
        self.routes: list[tuple[str, re.Pattern[str], str, Handler]] = [
            ("GET", re.compile(r"^/api/health$"), "health", self.health),
            ("GET", re.compile(r"^/api/groups$"), "list_groups", self.list_groups),
            ("POST", re.compile(r"^/api/groups$"), "create_group", self.create_group),
            ("GET", re.compile(r"^/api/groups/(?P<group_id>\d+)$"), "get_group", self.get_group),
            (
                "POST",
                re.compile(r"^/api/groups/(?P<group_id>\d+)/experiments$"),
                "create_experiment",
                self.create_experiment,
            ),
            (
                "GET",
                re.compile(r"^/api/groups/(?P<group_id>\d+)/reconcile$"),
                "reconcile",
                self.reconcile,
            ),
            (
                "GET",
                re.compile(r"^/api/groups/(?P<group_id>\d+)/events$"),
                "list_events",
                self.list_events,
            ),
            (
                "GET",
                re.compile(r"^/api/experiments/(?P<experiment_id>\d+)$"),
                "get_experiment",
                self.get_experiment,
            ),
            (
                "PATCH",
                re.compile(r"^/api/experiments/(?P<experiment_id>\d+)$"),
                "resize_experiment",
                self.resize_experiment,
            ),
            (
                "POST",
                re.compile(r"^/api/experiments/(?P<experiment_id>\d+)/start$"),
                "start_experiment",
                self.start_experiment,
            ),
            (
                "POST",
                re.compile(r"^/api/experiments/(?P<experiment_id>\d+)/settle$"),
                "settle_experiment",
                self.settle_experiment,
            ),
            (
                "POST",
                re.compile(r"^/api/experiments/(?P<experiment_id>\d+)/cancel$"),
                "cancel_experiment",
                self.cancel_experiment,
            ),
            (
                "POST",
                re.compile(r"^/api/experiments/(?P<experiment_id>\d+)/transfer$"),
                "transfer_minutes",
                self.transfer_minutes,
            ),
        ]

    # -- dispatch -----------------------------------------------------------

    def dispatch(
        self, method: str, raw_path: str, body: Optional[dict[str, Any]]
    ) -> tuple[int, dict[str, Any]]:
        path = urlsplit(raw_path).path.rstrip("/") or "/"
        allowed: set[str] = set()
        for route_method, pattern, _name, handler in self.routes:
            match = pattern.match(path)
            if not match:
                continue
            if route_method != method:
                allowed.add(route_method)
                continue
            kwargs = {k: int(v) for k, v in match.groupdict().items()}
            return 200, handler(body=body or {}, **kwargs)
        if allowed:
            raise ApiError(
                405,
                "method_not_allowed",
                f"{method} is not allowed on {path}",
                {"allowed_methods": sorted(allowed)},
            )
        raise ApiError(404, "not_found", f"no route for {method} {path}")

    # -- handlers -----------------------------------------------------------

    def health(self, *, body: dict[str, Any]) -> dict[str, Any]:
        return {"status": "ok"}

    def list_groups(self, *, body: dict[str, Any]) -> dict[str, Any]:
        return {"groups": self.store.list_groups()}

    def create_group(self, *, body: dict[str, Any]) -> dict[str, Any]:
        return self.store.create_group(body.get("name"), body.get("opening_minutes"))

    def get_group(self, *, group_id: int, body: dict[str, Any]) -> dict[str, Any]:
        return self.store.get_group(group_id)

    def create_experiment(self, *, group_id: int, body: dict[str, Any]) -> dict[str, Any]:
        return self.store.create_experiment(
            group_id, body.get("name"), body.get("estimated_minutes")
        )

    def reconcile(self, *, group_id: int, body: dict[str, Any]) -> dict[str, Any]:
        return self.store.reconcile(group_id)

    def list_events(self, *, group_id: int, body: dict[str, Any]) -> dict[str, Any]:
        # query string is parsed in the HTTP layer and injected as ``_query``
        limit = body.pop("_query", {}).get("limit", 500)
        if isinstance(limit, list):
            limit = limit[0]
        try:
            limit = int(limit)
        except (TypeError, ValueError):
            raise ApiError(400, "invalid_argument", "limit must be an integer")
        return self.store.list_events(group_id, limit)

    def get_experiment(self, *, experiment_id: int, body: dict[str, Any]) -> dict[str, Any]:
        return self.store.get_experiment(experiment_id)

    def resize_experiment(
        self, *, experiment_id: int, body: dict[str, Any]
    ) -> dict[str, Any]:
        return self.store.resize_experiment(experiment_id, body.get("estimated_minutes"))

    def start_experiment(self, *, experiment_id: int, body: dict[str, Any]) -> dict[str, Any]:
        return self.store.start_experiment(experiment_id)

    def settle_experiment(
        self, *, experiment_id: int, body: dict[str, Any]
    ) -> dict[str, Any]:
        return self.store.settle_experiment(experiment_id, body.get("actual_minutes"))

    def cancel_experiment(self, *, experiment_id: int, body: dict[str, Any]) -> dict[str, Any]:
        return self.store.cancel_experiment(experiment_id)

    def transfer_minutes(
        self, *, experiment_id: int, body: dict[str, Any]
    ) -> dict[str, Any]:
        return self.store.transfer_minutes(
            experiment_id,
            body.get("to_experiment_id"),
            body.get("minutes"),
        )


class RequestHandler(BaseHTTPRequestHandler):
    server_version = "LabMinutes/1.0"

    @property
    def application(self) -> "Application":
        return self.server.application  # type: ignore[attr-defined]

    # -- HTTP verbs ---------------------------------------------------------

    def do_GET(self) -> None:
        self._handle("GET")

    def do_POST(self) -> None:
        self._handle("POST")

    def do_PATCH(self) -> None:
        self._handle("PATCH")

    def do_DELETE(self) -> None:
        self._handle("DELETE")

    # -- plumbing -----------------------------------------------------------

    def _read_body(self) -> Optional[dict[str, Any]]:
        raw_length = self.headers.get("Content-Length")
        if raw_length is None:
            return None
        try:
            length = int(raw_length)
        except ValueError:
            raise ApiError(400, "invalid_request", "invalid Content-Length header")
        if length <= 0:
            return None
        if length > MAX_BODY_BYTES:
            raise ApiError(413, "payload_too_large", "request body is too large")
        raw = self.rfile.read(length)
        try:
            parsed = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ApiError(400, "invalid_json", f"request body is not valid JSON: {exc}")
        if not isinstance(parsed, dict):
            raise ApiError(400, "invalid_json", "request body must be a JSON object")
        return parsed

    def _handle(self, method: str) -> None:
        try:
            body = self._read_body()
            query = parse_qs(urlsplit(self.path).query)
            if query:
                body = dict(body or {})
                body["_query"] = query
            status, payload = self.application.dispatch(method, self.path, body)
        except ApiError as exc:
            status, payload = exc.status, exc.to_dict()
        except Exception:  # pragma: no cover - defensive
            traceback.print_exc()
            status, payload = 500, {
                "error": {"code": "internal_error", "message": "unexpected server error"}
            }
        self._send_json(status, payload)

    def _send_json(self, status: int, payload: dict[str, Any]) -> None:
        encoded = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def log_message(self, fmt: str, *args: Any) -> None:
        sys.stderr.write(
            "%s - %s\n" % (self.address_string(), fmt % args)
        )


class ApiServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address: tuple[str, int], application: Application) -> None:
        super().__init__(address, RequestHandler)
        self.application = application


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Laboratory shared compute-minute accounting API"
    )
    parser.add_argument("--host", default="127.0.0.1", help="bind address (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8000, help="bind port (default: 8000)")
    parser.add_argument(
        "--db",
        default="lab_minutes.db",
        help="SQLite database path (default: lab_minutes.db)",
    )
    parser.add_argument(
        "--seed-sample",
        action="store_true",
        help="create the 120-minute demo group if it does not exist yet",
    )
    return parser


def main(argv: Optional[list[str]] = None) -> int:
    args = build_parser().parse_args(argv)
    store = Store(args.db, seed_sample=args.seed_sample)
    server = ApiServer((args.host, args.port), Application(store))
    host, port = server.server_address[:2]
    print(f"lab-minutes API listening on http://{host}:{port}  (db={args.db})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nshutting down", file=sys.stderr)
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
