"""SQLite-backed accounting store for shared laboratory compute minutes.

Accounting model
----------------

Every group starts with ``opening_minutes``.  Minutes are integers.  At any
moment the group satisfies the invariant::

    opening_minutes == balance_minutes + reserved_minutes + consumed_minutes

* ``balance_minutes``   -- minutes that are still free to reserve (余额)
* ``reserved_minutes``  -- minutes currently held by active experiments (占用)
* ``consumed_minutes``  -- actual minutes of experiments that were settled (实际消耗)

Invariant maintenance, per operation:

* create experiment   : balance -= estimate, reserved += estimate
* resize up / down    : balance -= delta,    reserved += delta
* transfer            : reserved(src) -= n,  reserved(dst) += n
* settle              : reserved -= held, consumed += actual, balance += held - actual
* cancel              : reserved -= held, balance += held

Because every mutation happens inside a single ``BEGIN IMMEDIATE`` SQLite
transaction, concurrent writers are serialised and a group balance can never
be oversubscribed.  All mutations also append an audit event, so the history
can be inspected after a restart.
"""

from __future__ import annotations

import json
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any, Optional

ACTIVE_STATUSES = ("scheduled", "running")
TERMINAL_STATUSES = ("completed", "cancelled")

SCHEMA = """
CREATE TABLE IF NOT EXISTS groups (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    name             TEXT    NOT NULL UNIQUE,
    opening_minutes  INTEGER NOT NULL CHECK (opening_minutes >= 0),
    balance_minutes  INTEGER NOT NULL CHECK (balance_minutes >= 0)
);

CREATE TABLE IF NOT EXISTS experiments (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id           INTEGER NOT NULL REFERENCES groups(id),
    name               TEXT    NOT NULL,
    status             TEXT    NOT NULL
                       CHECK (status IN ('scheduled', 'running', 'completed', 'cancelled')),
    -- planned duration; kept equal to reserved_minutes while active
    estimated_minutes  INTEGER NOT NULL CHECK (estimated_minutes >= 0),
    -- minutes currently held for this experiment; 0 once terminal
    reserved_minutes   INTEGER NOT NULL CHECK (reserved_minutes >= 0),
    -- set exactly once when settled
    actual_minutes     INTEGER          CHECK (actual_minutes IS NULL OR actual_minutes >= 0),
    created_at         TEXT    NOT NULL,
    started_at         TEXT,
    ended_at           TEXT,
    version            INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS events (
    id                          INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id                    INTEGER NOT NULL REFERENCES groups(id),
    experiment_id               INTEGER,
    counterpart_experiment_id   INTEGER,
    correlation_id              TEXT,
    type                        TEXT    NOT NULL,
    minutes                     INTEGER NOT NULL DEFAULT 0,
    balance_after               INTEGER NOT NULL,
    detail                      TEXT,
    created_at                  TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_experiments_group ON experiments(group_id);
CREATE INDEX IF NOT EXISTS idx_events_group      ON events(group_id, id);
"""


class ApiError(Exception):
    """An error that maps directly onto an HTTP response."""

    def __init__(
        self,
        status: int,
        code: str,
        message: str,
        details: Optional[dict[str, Any]] = None,
    ) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.details = details or {}

    def to_dict(self) -> dict[str, Any]:
        error: dict[str, Any] = {"code": self.code, "message": self.message}
        if self.details:
            error["details"] = self.details
        return {"error": error}


# ---------------------------------------------------------------------------
# Validation helpers
# ---------------------------------------------------------------------------


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def require_int(value: Any, field: str, minimum: int = 0) -> int:
    # bool is a subclass of int; reject it explicitly.
    if isinstance(value, bool) or not isinstance(value, int):
        raise ApiError(
            400,
            "invalid_argument",
            f"{field} must be an integer number of minutes",
            {"field": field, "value": value},
        )
    if value < minimum:
        raise ApiError(
            400,
            "invalid_argument",
            f"{field} must be >= {minimum}",
            {"field": field, "value": value, "minimum": minimum},
        )
    return value


def require_name(value: Any, field: str = "name") -> str:
    if not isinstance(value, str) or not value.strip():
        raise ApiError(400, "invalid_argument", f"{field} must be a non-empty string")
    value = value.strip()
    if len(value) > 120:
        raise ApiError(400, "invalid_argument", f"{field} must be at most 120 characters")
    return value


def require_id(value: Any, field: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise ApiError(400, "invalid_argument", f"{field} must be a positive integer id")
    return value


def experiment_dict(row: sqlite3.Row) -> dict[str, Any]:
    status = row["status"]
    if status in ACTIVE_STATUSES:
        accounted = row["reserved_minutes"]
    elif status == "completed":
        accounted = row["actual_minutes"] or 0
    else:
        accounted = 0
    return {
        "id": row["id"],
        "group_id": row["group_id"],
        "name": row["name"],
        "status": status,
        "estimated_minutes": row["estimated_minutes"],
        "reserved_minutes": row["reserved_minutes"],
        "actual_minutes": row["actual_minutes"],
        "accounted_minutes": accounted,
        "is_active": status in ACTIVE_STATUSES,
        "created_at": row["created_at"],
        "started_at": row["started_at"],
        "ended_at": row["ended_at"],
        "version": row["version"],
    }


class Store:
    """Transactional storage + business rules for the minute accounting."""

    def __init__(self, db_path: str, *, seed_sample: bool = False) -> None:
        self.db_path = db_path
        self._init_schema()
        if seed_sample:
            self.ensure_sample_group()

    # -- connection / transaction plumbing ---------------------------------

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path, timeout=30.0, isolation_level=None)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA busy_timeout = 30000")
        return conn

    @contextmanager
    def _connection(self):
        conn = self._connect()
        try:
            yield conn
        finally:
            conn.close()

    @contextmanager
    def _transaction(self, conn: sqlite3.Connection):
        """Acquire the write lock immediately and commit or roll back atomically."""
        conn.execute("BEGIN IMMEDIATE")
        try:
            yield
        except BaseException:
            conn.execute("ROLLBACK")
            raise
        else:
            conn.execute("COMMIT")

    def _init_schema(self) -> None:
        conn = self._connect()
        try:
            conn.execute("PRAGMA journal_mode = WAL")
            conn.execute("PRAGMA synchronous = NORMAL")
            conn.executescript(SCHEMA)
        finally:
            conn.close()

    # -- row fetchers -------------------------------------------------------

    def _fetch_group_row(self, conn: sqlite3.Connection, group_id: int) -> dict[str, Any]:
        row = conn.execute(
            "SELECT id, name, opening_minutes, balance_minutes FROM groups WHERE id = ?",
            (group_id,),
        ).fetchone()
        if row is None:
            raise ApiError(404, "group_not_found", f"group {group_id} does not exist")
        return dict(row)

    def _fetch_experiment_row(self, conn: sqlite3.Connection, experiment_id: int) -> sqlite3.Row:
        row = conn.execute(
            "SELECT * FROM experiments WHERE id = ?", (experiment_id,)
        ).fetchone()
        if row is None:
            raise ApiError(
                404, "experiment_not_found", f"experiment {experiment_id} does not exist"
            )
        return row

    def _insert_event(
        self,
        conn: sqlite3.Connection,
        group_id: int,
        experiment_id: Optional[int],
        event_type: str,
        minutes: int,
        balance_after: int,
        *,
        counterpart_experiment_id: Optional[int] = None,
        correlation_id: Optional[str] = None,
        detail: Optional[dict[str, Any]] = None,
    ) -> None:
        conn.execute(
            """
            INSERT INTO events
                (group_id, experiment_id, counterpart_experiment_id, correlation_id,
                 type, minutes, balance_after, detail, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                group_id,
                experiment_id,
                counterpart_experiment_id,
                correlation_id,
                event_type,
                minutes,
                balance_after,
                json.dumps(detail, ensure_ascii=False) if detail is not None else None,
                now_iso(),
            ),
        )

    # -- group reads --------------------------------------------------------

    def _group_overview(
        self, conn: sqlite3.Connection, group_id: int, *, include_experiments: bool = True
    ) -> dict[str, Any]:
        group = self._fetch_group_row(conn, group_id)
        agg = conn.execute(
            """
            SELECT
                COALESCE(SUM(CASE WHEN status IN ('scheduled', 'running')
                                  THEN reserved_minutes ELSE 0 END), 0) AS reserved_minutes,
                COALESCE(SUM(CASE WHEN status = 'completed'
                                  THEN actual_minutes ELSE 0 END), 0)      AS consumed_minutes,
                COUNT(*)                                                    AS experiment_count
            FROM experiments
            WHERE group_id = ?
            """,
            (group_id,),
        ).fetchone()
        overview: dict[str, Any] = {
            "id": group["id"],
            "name": group["name"],
            "opening_minutes": group["opening_minutes"],
            "balance_minutes": group["balance_minutes"],
            "reserved_minutes": agg["reserved_minutes"],
            "consumed_minutes": agg["consumed_minutes"],
            "experiment_count": agg["experiment_count"],
        }
        if include_experiments:
            rows = conn.execute(
                "SELECT * FROM experiments WHERE group_id = ? ORDER BY id", (group_id,)
            ).fetchall()
            overview["experiments"] = [experiment_dict(row) for row in rows]
        return overview

    def list_groups(self) -> list[dict[str, Any]]:
        with self._connection() as conn:
            ids = conn.execute("SELECT id FROM groups ORDER BY id").fetchall()
            return [
                self._group_overview(conn, row["id"], include_experiments=False)
                for row in ids
            ]

    def get_group(self, group_id: int) -> dict[str, Any]:
        group_id = require_id(group_id, "group_id")
        with self._connection() as conn:
            return self._group_overview(conn, group_id)

    # -- group writes -------------------------------------------------------

    def create_group(self, name: Any, opening_minutes: Any) -> dict[str, Any]:
        name = require_name(name)
        opening = require_int(opening_minutes, "opening_minutes")
        with self._connection() as conn:
            try:
                with self._transaction(conn):
                    cur = conn.execute(
                        """
                        INSERT INTO groups (name, opening_minutes, balance_minutes)
                        VALUES (?, ?, ?)
                        """,
                        (name, opening, opening),
                    )
                    group_id = int(cur.lastrowid)
                    self._insert_event(
                        conn,
                        group_id,
                        None,
                        "group_created",
                        opening,
                        opening,
                        detail={"name": name, "opening_minutes": opening},
                    )
            except sqlite3.IntegrityError as exc:
                raise ApiError(
                    409, "group_exists", f"a group named {name!r} already exists"
                ) from exc
            return self._group_overview(conn, group_id)

    def ensure_sample_group(
        self, name: str = "lab-shared-pool", opening_minutes: int = 120
    ) -> dict[str, Any]:
        opening_minutes = require_int(opening_minutes, "opening_minutes")
        with self._connection() as conn:
            row = conn.execute("SELECT id FROM groups WHERE name = ?", (name,)).fetchone()
            if row is not None:
                return self._group_overview(conn, row["id"])
        return self.create_group(name, opening_minutes)

    # -- experiment reads ---------------------------------------------------

    def get_experiment(self, experiment_id: int) -> dict[str, Any]:
        experiment_id = require_id(experiment_id, "experiment_id")
        with self._connection() as conn:
            row = self._fetch_experiment_row(conn, experiment_id)
            return {
                "experiment": experiment_dict(row),
                "group": self._group_overview(conn, row["group_id"]),
            }

    # -- experiment writes --------------------------------------------------

    def create_experiment(
        self, group_id: Any, name: Any, estimated_minutes: Any
    ) -> dict[str, Any]:
        """Create a not-yet-started experiment and reserve its estimated minutes."""
        group_id = require_id(group_id, "group_id")
        name = require_name(name)
        estimate = require_int(estimated_minutes, "estimated_minutes")
        with self._connection() as conn:
            with self._transaction(conn):
                group = self._fetch_group_row(conn, group_id)
                available = group["balance_minutes"]
                if estimate > available:
                    raise ApiError(
                        409,
                        "insufficient_balance",
                        f"cannot reserve {estimate} minutes; only {available} available",
                        {
                            "available_minutes": available,
                            "requested_minutes": estimate,
                        },
                    )
                cur = conn.execute(
                    """
                    INSERT INTO experiments
                        (group_id, name, status, estimated_minutes, reserved_minutes,
                         created_at, version)
                    VALUES (?, ?, 'scheduled', ?, ?, ?, 0)
                    """,
                    (group_id, name, estimate, estimate, now_iso()),
                )
                experiment_id = int(cur.lastrowid)
                new_balance = available - estimate
                conn.execute(
                    "UPDATE groups SET balance_minutes = ? WHERE id = ?",
                    (new_balance, group_id),
                )
                self._insert_event(
                    conn,
                    group_id,
                    experiment_id,
                    "experiment_created",
                    estimate,
                    new_balance,
                    detail={"name": name, "estimated_minutes": estimate},
                )
            row = self._fetch_experiment_row(conn, experiment_id)
            return {
                "experiment": experiment_dict(row),
                "group": self._group_overview(conn, group_id),
            }

    def resize_experiment(
        self, experiment_id: Any, estimated_minutes: Any
    ) -> dict[str, Any]:
        """Change the estimate of a not-yet-started experiment.

        Increases are charged against the current balance.  The whole change is
        one transaction, so a rejected resize leaves the reservation and the
        balance untouched.
        """
        experiment_id = require_id(experiment_id, "experiment_id")
        new_estimate = require_int(estimated_minutes, "estimated_minutes")
        with self._connection() as conn:
            with self._transaction(conn):
                row = self._fetch_experiment_row(conn, experiment_id)
                if row["status"] != "scheduled":
                    raise ApiError(
                        409,
                        "invalid_state",
                        f"only not-yet-started experiments can be resized; "
                        f"experiment {experiment_id} is {row['status']!r}",
                        {"status": row["status"]},
                    )
                group = self._fetch_group_row(conn, row["group_id"])
                old_estimate = row["estimated_minutes"]
                delta = new_estimate - old_estimate
                available = group["balance_minutes"]
                if delta > available:
                    raise ApiError(
                        409,
                        "insufficient_balance",
                        f"resize needs {delta} more minutes; only {available} available",
                        {
                            "available_minutes": available,
                            "requested_increase_minutes": delta,
                            "current_estimate_minutes": old_estimate,
                            "requested_estimate_minutes": new_estimate,
                        },
                    )
                cur = conn.execute(
                    """
                    UPDATE experiments
                       SET estimated_minutes = ?, reserved_minutes = ?, version = version + 1
                     WHERE id = ? AND status = 'scheduled'
                    """,
                    (new_estimate, new_estimate, experiment_id),
                )
                if cur.rowcount != 1:  # pragma: no cover - guarded by transaction
                    raise ApiError(
                        409, "concurrent_state_change", "experiment state changed concurrently"
                    )
                new_balance = available - delta
                conn.execute(
                    "UPDATE groups SET balance_minutes = ? WHERE id = ?",
                    (new_balance, group["id"]),
                )
                if delta != 0:
                    self._insert_event(
                        conn,
                        group["id"],
                        experiment_id,
                        "experiment_resized",
                        delta,
                        new_balance,
                        detail={
                            "old_estimate_minutes": old_estimate,
                            "new_estimate_minutes": new_estimate,
                            "delta_minutes": delta,
                        },
                    )
            row = self._fetch_experiment_row(conn, experiment_id)
            return {
                "experiment": experiment_dict(row),
                "group": self._group_overview(conn, row["group_id"]),
            }

    def start_experiment(self, experiment_id: Any) -> dict[str, Any]:
        """Move a scheduled experiment into the running state."""
        experiment_id = require_id(experiment_id, "experiment_id")
        with self._connection() as conn:
            with self._transaction(conn):
                row = self._fetch_experiment_row(conn, experiment_id)
                if row["status"] != "scheduled":
                    raise ApiError(
                        409,
                        "invalid_state",
                        f"only scheduled experiments can be started; "
                        f"experiment {experiment_id} is {row['status']!r}",
                        {"status": row["status"]},
                    )
                cur = conn.execute(
                    """
                    UPDATE experiments
                       SET status = 'running', started_at = ?, version = version + 1
                     WHERE id = ? AND status = 'scheduled'
                    """,
                    (now_iso(), experiment_id),
                )
                if cur.rowcount != 1:  # pragma: no cover
                    raise ApiError(
                        409, "concurrent_state_change", "experiment state changed concurrently"
                    )
                group = self._fetch_group_row(conn, row["group_id"])
                self._insert_event(
                    conn,
                    group["id"],
                    experiment_id,
                    "experiment_started",
                    0,
                    group["balance_minutes"],
                )
            row = self._fetch_experiment_row(conn, experiment_id)
            return {
                "experiment": experiment_dict(row),
                "group": self._group_overview(conn, row["group_id"]),
            }

    def settle_experiment(self, experiment_id: Any, actual_minutes: Any) -> dict[str, Any]:
        """Finish an experiment and return the unused part of its reservation once.

        A settled or cancelled experiment can never be settled again, so each
        reservation has exactly one terminal state.
        """
        experiment_id = require_id(experiment_id, "experiment_id")
        actual = require_int(actual_minutes, "actual_minutes")
        with self._connection() as conn:
            with self._transaction(conn):
                row = self._fetch_experiment_row(conn, experiment_id)
                if row["status"] == "completed":
                    raise ApiError(
                        409,
                        "already_settled",
                        f"experiment {experiment_id} was already settled",
                        {"status": row["status"], "actual_minutes": row["actual_minutes"]},
                    )
                if row["status"] == "cancelled":
                    raise ApiError(
                        409,
                        "already_cancelled",
                        f"experiment {experiment_id} was cancelled and cannot be settled",
                        {"status": row["status"]},
                    )
                if row["status"] not in ACTIVE_STATUSES:
                    raise ApiError(
                        409, "invalid_state", f"experiment {experiment_id} cannot be settled"
                    )
                held = row["reserved_minutes"]
                if actual > held:
                    raise ApiError(
                        409,
                        "actual_exceeds_reserved",
                        f"actual {actual} minutes exceeds the {held} reserved minutes",
                        {"reserved_minutes": held, "actual_minutes": actual},
                    )
                returned = held - actual
                cur = conn.execute(
                    """
                    UPDATE experiments
                       SET status = 'completed',
                           actual_minutes = ?,
                           reserved_minutes = 0,
                           ended_at = ?,
                           version = version + 1
                     WHERE id = ? AND status IN ('scheduled', 'running')
                    """,
                    (actual, now_iso(), experiment_id),
                )
                if cur.rowcount != 1:  # pragma: no cover
                    raise ApiError(
                        409, "concurrent_state_change", "experiment state changed concurrently"
                    )
                group = self._fetch_group_row(conn, row["group_id"])
                new_balance = group["balance_minutes"] + returned
                conn.execute(
                    "UPDATE groups SET balance_minutes = ? WHERE id = ?",
                    (new_balance, group["id"]),
                )
                self._insert_event(
                    conn,
                    group["id"],
                    experiment_id,
                    "experiment_settled",
                    actual,
                    new_balance,
                    detail={
                        "reserved_minutes": held,
                        "actual_minutes": actual,
                        "returned_minutes": returned,
                    },
                )
            row = self._fetch_experiment_row(conn, experiment_id)
            return {
                "experiment": experiment_dict(row),
                "group": self._group_overview(conn, row["group_id"]),
            }

    def cancel_experiment(self, experiment_id: Any) -> dict[str, Any]:
        """Cancel an experiment and return its whole reservation once."""
        experiment_id = require_id(experiment_id, "experiment_id")
        with self._connection() as conn:
            with self._transaction(conn):
                row = self._fetch_experiment_row(conn, experiment_id)
                if row["status"] == "completed":
                    raise ApiError(
                        409,
                        "already_settled",
                        f"experiment {experiment_id} was already settled and cannot be cancelled",
                        {"status": row["status"]},
                    )
                if row["status"] == "cancelled":
                    raise ApiError(
                        409,
                        "already_cancelled",
                        f"experiment {experiment_id} was already cancelled",
                        {"status": row["status"]},
                    )
                returned = row["reserved_minutes"]
                cur = conn.execute(
                    """
                    UPDATE experiments
                       SET status = 'cancelled',
                           reserved_minutes = 0,
                           ended_at = ?,
                           version = version + 1
                     WHERE id = ? AND status IN ('scheduled', 'running')
                    """,
                    (now_iso(), experiment_id),
                )
                if cur.rowcount != 1:  # pragma: no cover
                    raise ApiError(
                        409, "concurrent_state_change", "experiment state changed concurrently"
                    )
                group = self._fetch_group_row(conn, row["group_id"])
                new_balance = group["balance_minutes"] + returned
                conn.execute(
                    "UPDATE groups SET balance_minutes = ? WHERE id = ?",
                    (new_balance, group["id"]),
                )
                self._insert_event(
                    conn,
                    group["id"],
                    experiment_id,
                    "experiment_cancelled",
                    returned,
                    new_balance,
                    detail={"returned_minutes": returned},
                )
            row = self._fetch_experiment_row(conn, experiment_id)
            return {
                "experiment": experiment_dict(row),
                "group": self._group_overview(conn, row["group_id"]),
            }

    def transfer_minutes(
        self, from_experiment_id: Any, to_experiment_id: Any, minutes: Any
    ) -> dict[str, Any]:
        """Move reserved minutes between two experiments of the same group.

        The source loses the minutes and the target (which must not have
        started) gains them in one transaction.  Both legs share a
        ``correlation_id`` so the pair remains traceable after a restart.
        """
        from_id = require_id(from_experiment_id, "from_experiment_id")
        to_id = require_id(to_experiment_id, "to_experiment_id")
        amount = require_int(minutes, "minutes", minimum=1)
        if from_id == to_id:
            raise ApiError(
                400, "invalid_argument", "cannot transfer minutes to the same experiment"
            )
        with self._connection() as conn:
            with self._transaction(conn):
                source = self._fetch_experiment_row(conn, from_id)
                target = self._fetch_experiment_row(conn, to_id)
                if source["group_id"] != target["group_id"]:
                    raise ApiError(
                        409,
                        "cross_group_transfer",
                        "both experiments must belong to the same group",
                        {
                            "from_group_id": source["group_id"],
                            "to_group_id": target["group_id"],
                        },
                    )
                if source["status"] not in ACTIVE_STATUSES:
                    raise ApiError(
                        409,
                        "invalid_state",
                        f"source experiment {from_id} is {source['status']!r} and holds no reservation",
                        {"status": source["status"]},
                    )
                if target["status"] != "scheduled":
                    raise ApiError(
                        409,
                        "target_not_scheduled",
                        f"target experiment {to_id} must not have started; "
                        f"it is {target['status']!r}",
                        {"status": target["status"]},
                    )
                if amount > source["reserved_minutes"]:
                    raise ApiError(
                        409,
                        "insufficient_reservation",
                        f"source holds {source['reserved_minutes']} minutes; "
                        f"cannot transfer {amount}",
                        {
                            "reserved_minutes": source["reserved_minutes"],
                            "requested_minutes": amount,
                        },
                    )
                group_id = source["group_id"]
                balance = self._fetch_group_row(conn, group_id)["balance_minutes"]
                correlation_id = uuid.uuid4().hex
                cur = conn.execute(
                    """
                    UPDATE experiments
                       SET estimated_minutes = estimated_minutes - ?,
                           reserved_minutes  = reserved_minutes - ?,
                           version = version + 1
                     WHERE id = ? AND status IN ('scheduled', 'running')
                    """,
                    (amount, amount, from_id),
                )
                if cur.rowcount != 1:  # pragma: no cover
                    raise ApiError(
                        409, "concurrent_state_change", "source state changed concurrently"
                    )
                cur = conn.execute(
                    """
                    UPDATE experiments
                       SET estimated_minutes = estimated_minutes + ?,
                           reserved_minutes  = reserved_minutes + ?,
                           version = version + 1
                     WHERE id = ? AND status = 'scheduled'
                    """,
                    (amount, amount, to_id),
                )
                if cur.rowcount != 1:  # pragma: no cover
                    raise ApiError(
                        409, "concurrent_state_change", "target state changed concurrently"
                    )
                self._insert_event(
                    conn,
                    group_id,
                    from_id,
                    "transfer_out",
                    amount,
                    balance,
                    counterpart_experiment_id=to_id,
                    correlation_id=correlation_id,
                    detail={"to_experiment_id": to_id, "minutes": amount},
                )
                self._insert_event(
                    conn,
                    group_id,
                    to_id,
                    "transfer_in",
                    amount,
                    balance,
                    counterpart_experiment_id=from_id,
                    correlation_id=correlation_id,
                    detail={"from_experiment_id": from_id, "minutes": amount},
                )
            return {
                "from": experiment_dict(self._fetch_experiment_row(conn, from_id)),
                "to": experiment_dict(self._fetch_experiment_row(conn, to_id)),
                "minutes": amount,
                "correlation_id": correlation_id,
                "group": self._group_overview(conn, group_id),
            }

    # -- audit / reconciliation --------------------------------------------

    def list_events(self, group_id: int, limit: int = 500) -> dict[str, Any]:
        group_id = require_id(group_id, "group_id")
        limit = require_int(limit, "limit", minimum=1)
        with self._connection() as conn:
            self._fetch_group_row(conn, group_id)
            rows = conn.execute(
                """
                SELECT * FROM events WHERE group_id = ? ORDER BY id ASC LIMIT ?
                """,
                (group_id, limit),
            ).fetchall()
            events = []
            for row in rows:
                events.append(
                    {
                        "id": row["id"],
                        "group_id": row["group_id"],
                        "experiment_id": row["experiment_id"],
                        "counterpart_experiment_id": row["counterpart_experiment_id"],
                        "correlation_id": row["correlation_id"],
                        "type": row["type"],
                        "minutes": row["minutes"],
                        "balance_after": row["balance_after"],
                        "detail": json.loads(row["detail"]) if row["detail"] else None,
                        "created_at": row["created_at"],
                    }
                )
            return {"group_id": group_id, "events": events}

    def reconcile(self, group_id: int) -> dict[str, Any]:
        """Verify opening == balance + reserved + consumed for a group."""
        group_id = require_id(group_id, "group_id")
        with self._connection() as conn:
            group = self._fetch_group_row(conn, group_id)
            rows = conn.execute(
                "SELECT * FROM experiments WHERE group_id = ? ORDER BY id", (group_id,)
            ).fetchall()
        breakdown = []
        reserved_total = 0
        consumed_total = 0
        for row in rows:
            if row["status"] in ACTIVE_STATUSES:
                accounted = row["reserved_minutes"]
                reserved_total += accounted
            elif row["status"] == "completed":
                accounted = row["actual_minutes"] or 0
                consumed_total += accounted
            else:
                accounted = 0
            breakdown.append(
                {
                    "experiment_id": row["id"],
                    "name": row["name"],
                    "status": row["status"],
                    "reserved_minutes": (
                        row["reserved_minutes"]
                        if row["status"] in ACTIVE_STATUSES
                        else 0
                    ),
                    "actual_minutes": (
                        row["actual_minutes"] if row["status"] == "completed" else None
                    ),
                    "accounted_minutes": accounted,
                }
            )
        balance = group["balance_minutes"]
        accounted_total = balance + reserved_total + consumed_total
        return {
            "group_id": group_id,
            "group_name": group["name"],
            "opening_minutes": group["opening_minutes"],
            "balance_minutes": balance,
            "reserved_minutes": reserved_total,
            "consumed_minutes": consumed_total,
            "accounted_minutes": accounted_total,
            "difference_minutes": accounted_total - group["opening_minutes"],
            "balanced": accounted_total == group["opening_minutes"],
            "experiments": breakdown,
        }
