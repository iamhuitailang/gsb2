#!/usr/bin/env python3
"""End-to-end demo of the lab-minute API over a real loopback HTTP socket.

Requirement 5: a 120-minute group with two simultaneous reservations, one
transfer and one partial settlement, then a reconciliation showing
``opening == balance + reserved + consumed``.

Usage::

    python scripts/demo.py            # uses an in-memory temp database
    python scripts/demo.py --keep     # keep the sqlite file, print its path
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile
import threading
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.server import ApiServer, Application  # noqa: E402
from app.store import Store  # noqa: E402


class Client:
    def __init__(self, port: int) -> None:
        self.base = f"http://127.0.0.1:{port}"

    def call(self, method: str, path: str, body: dict | None = None):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(
            self.base + path,
            data=data,
            headers={"Content-Type": "application/json"} if data else {},
            method=method,
        )
        try:
            with urllib.request.urlopen(req) as resp:
                return resp.status, json.loads(resp.read())
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read())


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--keep", action="store_true", help="keep the demo database file")
    args = parser.parse_args(argv)

    tmpdir = tempfile.mkdtemp(prefix="lab-minutes-demo-")
    db_path = os.path.join(tmpdir, "demo.db")
    store = Store(db_path)
    server = ApiServer(("127.0.0.1", 0), Application(store))
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    client = Client(port)
    try:
        status, group = client.call(
            "POST", "/api/groups", {"name": "lab-shared-pool", "opening_minutes": 120}
        )
        assert status == 200, group
        gid = group["id"]
        print(f"group #{gid} '{group['name']}' opening={group['opening_minutes']} min")

        def show(label: str, g: dict) -> None:
            print(
                f"  {label:<26} balance={g['balance_minutes']:>3}  "
                f"reserved={g['reserved_minutes']:>3}  consumed={g['consumed_minutes']:>3}"
            )

        show("start", group)

        _, a = client.call(
            "POST", f"/api/groups/{gid}/experiments", {"name": "exp-A", "estimated_minutes": 50}
        )
        _, b = client.call(
            "POST", f"/api/groups/{gid}/experiments", {"name": "exp-B", "estimated_minutes": 40}
        )
        a_id, b_id = a["experiment"]["id"], b["experiment"]["id"]
        show("after two reservations", b["group"])

        _, moved = client.call(
            "POST",
            f"/api/experiments/{a_id}/transfer",
            {"to_experiment_id": b_id, "minutes": 20},
        )
        assert moved["group"]["balance_minutes"] == b["group"]["balance_minutes"], moved
        show("after transfer A->B (20m)", moved["group"])
        print(
            f"    A reserved={moved['from']['reserved_minutes']}  "
            f"B reserved={moved['to']['reserved_minutes']}  "
            f"correlation={moved['correlation_id']}"
        )

        client.call("POST", f"/api/experiments/{a_id}/start")
        _, settled = client.call(
            "POST", f"/api/experiments/{a_id}/settle", {"actual_minutes": 25}
        )
        show("after partial settle A=25m", settled["group"])

        _, report = client.call("GET", f"/api/groups/{gid}/reconcile")
        print("\nreconciliation:")
        print(f"  opening   = {report['opening_minutes']}")
        print(f"  balance   = {report['balance_minutes']}")
        print(f"  reserved  = {report['reserved_minutes']}")
        print(f"  consumed  = {report['consumed_minutes']}")
        print(
            f"  sum       = {report['balance_minutes'] + report['reserved_minutes'] + report['consumed_minutes']}"
            f"  (balanced={report['balanced']}, diff={report['difference_minutes']})"
        )

        _, events = client.call("GET", f"/api/groups/{gid}/events")
        print(f"\naudit events ({len(events['events'])}):")
        for ev in events["events"]:
            extra = f" corr={ev['correlation_id'][:8]}" if ev["correlation_id"] else ""
            print(
                f"  #{ev['id']:<2} {ev['type']:<20} exp={ev['experiment_id']} "
                f"min={ev['minutes']:<3} balance_after={ev['balance_after']}{extra}"
            )

        if not report["balanced"]:
            print("\nERROR: ledger is not balanced", file=sys.stderr)
            return 1
        print("\nOK: opening == balance + reserved + consumed")
        return 0
    finally:
        server.shutdown()
        server.server_close()
        thread.join()
        if args.keep:
            print(f"\ndatabase kept at {db_path}")
        else:
            import shutil

            shutil.rmtree(tmpdir, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
