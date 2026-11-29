"""校对样稿分配服务 —— 核心逻辑。

边界语义:
- 领取(claim): 单事务内先扫过期分配, 再按 (优先级降序, 入队时间升序) 取下一份,
  SQLite BEGIN IMMEDIATE + 进程内锁保证并发领取只有一方成功。
- 期限(lease): 分配带 deadline, 到期后由 sweep 标记 expired 并把样稿回队。
- 迟到确认: complete/return 必须携带 assignment_id; 分配一旦被重分,
  旧 assignment 已非 active, 旧校对员的操作一律拒绝。
- 退回幂等: 对同一 assignment 重复 return 返回相同结果, 不重复入队。
- 时钟: 虚拟时钟持久化在 meta 表, 重启后有效/已到期分配照常识别。
"""

import sqlite3
import threading

DEFAULT_LEASE_SECONDS = 300

SEED_PROOFREADERS = ["alice", "bob"]

# (标题, 字数, 优先级) —— 不同长度、不同优先级
SEED_SAMPLES = [
    ("短讯-天气快报", 320, 1),
    ("评论-社区食堂", 1500, 2),
    ("特写-老城修表匠", 4200, 3),
    ("深度-河道治理追踪", 9800, 2),
    ("长篇-产业转移调查", 21000, 1),
]

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS samples (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    length INTEGER NOT NULL,
    priority INTEGER NOT NULL,
    enqueued_at REAL NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('waiting', 'assigned', 'confirmed'))
);
CREATE TABLE IF NOT EXISTS assignments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sample_id INTEGER NOT NULL REFERENCES samples(id),
    proofreader TEXT NOT NULL,
    assigned_at REAL NOT NULL,
    deadline REAL NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('active', 'completed', 'returned', 'expired')),
    finished_at REAL
);
"""


class ServiceError(Exception):
    """业务冲突, 对应 HTTP 409。"""

    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message


class ProofreadService:
    def __init__(self, db_path, lease_seconds=DEFAULT_LEASE_SECONDS):
        self.lease_seconds = lease_seconds
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA journal_mode=WAL")
        self._conn.execute("PRAGMA foreign_keys=ON")
        with self._conn:
            self._conn.executescript(SCHEMA)
            self._conn.execute(
                "INSERT OR IGNORE INTO meta(key, value) VALUES ('virtual_now', '0')"
            )
        self._seed_if_empty()

    def close(self):
        self._conn.close()

    # ---- 时钟 ----

    def now(self):
        row = self._conn.execute(
            "SELECT value FROM meta WHERE key='virtual_now'"
        ).fetchone()
        return float(row["value"])

    def advance_clock(self, seconds):
        if seconds < 0:
            raise ServiceError("invalid_clock", "只能向未来拨动时钟")
        with self._lock, self._conn:
            new_now = self.now() + seconds
            self._conn.execute(
                "UPDATE meta SET value=? WHERE key='virtual_now'", (str(new_now),)
            )
            return new_now

    # ---- 内部 ----

    def _seed_if_empty(self):
        with self._lock, self._conn:
            row = self._conn.execute("SELECT COUNT(*) AS n FROM samples").fetchone()
            if row["n"]:
                return
            now = self.now()
            self._conn.executemany(
                "INSERT INTO samples(title, length, priority, enqueued_at, status)"
                " VALUES (?, ?, ?, ?, 'waiting')",
                [(t, l, p, now) for t, l, p in SEED_SAMPLES],
            )

    def _sweep_expired(self, now):
        """把已超期的 active 分配标记 expired, 对应样稿回队。须在写事务内调用。"""
        expired = self._conn.execute(
            "SELECT id, sample_id FROM assignments"
            " WHERE state='active' AND deadline <= ?",
            (now,),
        ).fetchall()
        for a in expired:
            self._conn.execute(
                "UPDATE assignments SET state='expired', finished_at=? WHERE id=?",
                (now, a["id"]),
            )
            self._conn.execute(
                "UPDATE samples SET status='waiting' WHERE id=?", (a["sample_id"],)
            )
        return len(expired)

    def _get_assignment(self, assignment_id):
        return self._conn.execute(
            "SELECT * FROM assignments WHERE id=?", (assignment_id,)
        ).fetchone()

    # ---- 业务操作 ----

    def claim(self, proofreader):
        """领取下一份。并发安全: 整个 扫描+选取+分配 在一个 IMMEDIATE 事务里。"""
        if proofreader not in SEED_PROOFREADERS:
            raise ServiceError("unknown_proofreader", f"未知校对员: {proofreader}")
        with self._lock:
            self._conn.execute("BEGIN IMMEDIATE")
            try:
                now = self.now()
                self._sweep_expired(now)
                sample = self._conn.execute(
                    "SELECT * FROM samples WHERE status='waiting'"
                    " ORDER BY priority DESC, enqueued_at ASC, id ASC LIMIT 1"
                ).fetchone()
                if sample is None:
                    raise ServiceError("empty_queue", "没有等待中的样稿")
                cur = self._conn.execute(
                    "INSERT INTO assignments"
                    " (sample_id, proofreader, assigned_at, deadline, state)"
                    " VALUES (?, ?, ?, ?, 'active')",
                    (
                        sample["id"],
                        proofreader,
                        now,
                        now + self.lease_seconds,
                    ),
                )
                self._conn.execute(
                    "UPDATE samples SET status='assigned' WHERE id=?",
                    (sample["id"],),
                )
                self._conn.commit()
                return {
                    "assignment_id": cur.lastrowid,
                    "sample_id": sample["id"],
                    "title": sample["title"],
                    "proofreader": proofreader,
                    "assigned_at": now,
                    "deadline": now + self.lease_seconds,
                }
            except Exception:
                self._conn.rollback()
                raise

    def _finish(self, sample_id, proofreader, assignment_id, action):
        """complete / return 的公共校验与状态迁移。"""
        with self._lock:
            self._conn.execute("BEGIN IMMEDIATE")
            try:
                now = self.now()
                self._sweep_expired(now)
                a = self._get_assignment(assignment_id)
                if a is None or a["sample_id"] != sample_id:
                    raise ServiceError("not_found", "分配不存在")
                if a["proofreader"] != proofreader:
                    raise ServiceError("not_owner", "该分配不属于此校对员")
                if a["state"] == "returned" and action == "returned":
                    newer = self._conn.execute(
                        "SELECT COUNT(*) AS n FROM assignments"
                        " WHERE sample_id=? AND id > ?",
                        (sample_id, assignment_id),
                    ).fetchone()["n"]
                    if newer:
                        # 已重分他人, 旧退回请求属于过期请求, 不得视为幂等成功
                        raise ServiceError(
                            "stale_assignment",
                            "样稿已重新分配, 旧的退回请求被拒绝",
                        )
                    # 退回幂等: 重复请求直接成功, 不重复入队
                    self._conn.commit()
                    return {
                        "sample_id": sample_id,
                        "assignment_id": assignment_id,
                        "state": "returned",
                        "idempotent": True,
                    }
                if a["state"] != "active":
                    raise ServiceError(
                        "stale_assignment",
                        f"分配已{a['state']}, 迟到的{action}请求被拒绝",
                    )
                self._conn.execute(
                    "UPDATE assignments SET state=?, finished_at=? WHERE id=?",
                    (action, now, assignment_id),
                )
                new_status = "confirmed" if action == "completed" else "waiting"
                self._conn.execute(
                    "UPDATE samples SET status=? WHERE id=?", (new_status, sample_id)
                )
                self._conn.commit()
                return {
                    "sample_id": sample_id,
                    "assignment_id": assignment_id,
                    "state": action,
                    "idempotent": False,
                }
            except Exception:
                self._conn.rollback()
                raise

    def complete(self, sample_id, proofreader, assignment_id):
        return self._finish(sample_id, proofreader, assignment_id, "completed")

    def send_back(self, sample_id, proofreader, assignment_id):
        return self._finish(sample_id, proofreader, assignment_id, "returned")

    # ---- 查询 ----

    def list_samples(self, status=None):
        with self._lock, self._conn:
            self._sweep_expired(self.now())
            sql = (
                "SELECT s.*, a.id AS assignment_id, a.proofreader, a.deadline"
                " FROM samples s"
                " LEFT JOIN assignments a ON a.sample_id = s.id AND a.state='active'"
            )
            params = ()
            if status:
                sql += " WHERE s.status=?"
                params = (status,)
            sql += " ORDER BY s.id"
            return [dict(r) for r in self._conn.execute(sql, params).fetchall()]

    def sample_detail(self, sample_id):
        with self._lock, self._conn:
            self._sweep_expired(self.now())
            sample = self._conn.execute(
                "SELECT * FROM samples WHERE id=?", (sample_id,)
            ).fetchone()
            if sample is None:
                raise ServiceError("not_found", "样稿不存在")
            history = self._conn.execute(
                "SELECT * FROM assignments WHERE sample_id=? ORDER BY id",
                (sample_id,),
            ).fetchall()
            return {
                "sample": dict(sample),
                "history": [dict(h) for h in history],
            }
