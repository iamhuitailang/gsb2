"""SQLite 持久化层。

- 单进程内用一把互斥锁把所有变更串行化, 配合版本号做乐观并发核对
- idempotency 表记录每个幂等键的响应, 操作重试不会重复扣款/重复确认
- rounds 表留痕每次确认/重算采用的数字, 重启后可按批次逐轮查询
"""
import json
import sqlite3
import threading
import uuid
from datetime import datetime, timezone

from .apportion import (
    ApportionError,
    ShortfallError,
    allocate_tree,
    index_nodes,
)

SCHEMA = """
CREATE TABLE IF NOT EXISTS batches (
    id TEXT PRIMARY KEY,
    config_json TEXT NOT NULL,
    total INTEGER NOT NULL,
    version INTEGER NOT NULL,
    plan_json TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rounds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    action TEXT NOT NULL,
    detail_json TEXT NOT NULL,
    plan_json TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS confirmations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    node_path TEXT NOT NULL,
    amount INTEGER NOT NULL,
    idempotency_key TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(batch_id, node_path)
);
CREATE TABLE IF NOT EXISTS idempotency (
    batch_id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    response_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (batch_id, idempotency_key)
);
"""


class ConflictError(Exception):
    """版本不符/重复确认/幂等键冲突(对应 HTTP 409)。"""

    def __init__(self, reason, message):
        self.reason = reason
        super().__init__(message)


def _now():
    return datetime.now(timezone.utc).isoformat()


def _deepcopy_plan(plan):
    return json.loads(json.dumps(plan, ensure_ascii=False))


class Store:
    def __init__(self, db_path):
        self.db_path = db_path
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA journal_mode=WAL;")
        self._conn.executescript(SCHEMA)
        self._conn.commit()

    def close(self):
        with self._lock:
            self._conn.close()

    # ---------- 内部工具 ----------
    def _get_batch_row(self, batch_id):
        row = self._conn.execute(
            "SELECT * FROM batches WHERE id=?", (batch_id,)
        ).fetchone()
        if row is None:
            raise ConflictError("batch_not_found", f"批次不存在: {batch_id}")
        return row

    def _record_round(self, batch_id, version, action, detail, plan):
        self._conn.execute(
            "INSERT INTO rounds(batch_id, version, action, detail_json, plan_json, created_at)"
            " VALUES(?,?,?,?,?,?)",
            (batch_id, version, action,
             json.dumps(detail, ensure_ascii=False),
             json.dumps(plan, ensure_ascii=False), _now()),
        )

    def _record_idempotent(self, batch_id, key, response):
        if key:
            self._conn.execute(
                "INSERT OR IGNORE INTO idempotency(batch_id, idempotency_key, response_json, created_at)"
                " VALUES(?,?,?,?)",
                (batch_id, key, json.dumps(response, ensure_ascii=False), _now()),
            )

    def _stored_idempotent(self, batch_id, key):
        if not key:
            return None
        row = self._conn.execute(
            "SELECT response_json FROM idempotency WHERE batch_id=? AND idempotency_key=?",
            (batch_id, key),
        ).fetchone()
        return json.loads(row["response_json"]) if row else None

    def _locked_map(self, batch_id):
        rows = self._conn.execute(
            "SELECT node_path, amount FROM confirmations WHERE batch_id=?",
            (batch_id,),
        ).fetchall()
        return {r["node_path"]: r["amount"] for r in rows}

    @staticmethod
    def _merge_locked(plan, old_index):
        """把锁定节点的旧子树原样接回新方案, 保证「老分法留得住」。"""
        for node in plan:
            if node.get("locked"):
                old = old_index[node["path"]]
                node["confirmed"] = True
                node["children"] = _deepcopy_plan(old.get("children", []))
            else:
                Store._merge_locked(node["children"], old_index)
        return plan

    def _public_state(self, row):
        plan = json.loads(row["plan_json"])
        return {
            "batch_id": row["id"],
            "total": row["total"],
            "version": row["version"],
            "groups": json.loads(row["config_json"]),
            "plan": plan,
        }

    # ---------- 对外操作(均在同一把锁内完成读-算-写) ----------
    def create_batch(self, total, groups):
        with self._lock:
            plan = allocate_tree(groups, total)  # 入参非法时直接抛 ApportionError
            batch_id = uuid.uuid4().hex
            state = {
                "batch_id": batch_id,
                "total": total,
                "version": 1,
                "groups": groups,
                "plan": plan,
            }
            self._conn.execute(
                "INSERT INTO batches(id, config_json, total, version, plan_json, created_at)"
                " VALUES(?,?,?,?,?,?)",
                (batch_id, json.dumps(groups, ensure_ascii=False), total, 1,
                 json.dumps(plan, ensure_ascii=False), _now()),
            )
            self._record_round(batch_id, 1, "create",
                               {"total": total}, plan)
            self._conn.commit()
            return state

    def confirm(self, batch_id, node_path, expected_version, idem_key):
        with self._lock:
            cached = self._stored_idempotent(batch_id, idem_key)
            if cached is not None:
                return cached, True  # 重试: 回放首次响应, 不再扣款

            row = self._get_batch_row(batch_id)
            if expected_version is not None and expected_version != row["version"]:
                raise ConflictError(
                    "version_conflict",
                    f"版本不符: 请求基于 v{expected_version}, 当前为 v{row['version']}",
                )

            old_plan = json.loads(row["plan_json"])
            old_index = index_nodes(old_plan)
            if node_path not in old_index:
                raise ApportionError(f"节点不存在: {node_path}")

            existing = self._conn.execute(
                "SELECT 1 FROM confirmations WHERE batch_id=? AND node_path=?",
                (batch_id, node_path),
            ).fetchone()
            if existing:
                raise ConflictError("already_confirmed", f"节点已确认: {node_path}")
            # 祖先/后代已确认则互斥, 避免锁定范围交叉
            for confirmed_path in self._locked_map(batch_id):
                if node_path == confirmed_path:
                    raise ConflictError("already_confirmed", f"节点已确认: {node_path}")
                if node_path.startswith(confirmed_path + "/"):
                    raise ConflictError("ancestor_confirmed",
                                        f"祖先节点 {confirmed_path} 已确认, 子节点不可单独确认")
                if confirmed_path.startswith(node_path + "/"):
                    raise ConflictError("descendant_confirmed",
                                        f"后代节点 {confirmed_path} 已确认, 父节点不可确认")

            amount = old_index[node_path]["amount"]
            new_version = row["version"] + 1
            self._conn.execute(
                "INSERT INTO confirmations(batch_id, version, node_path, amount, idempotency_key, created_at)"
                " VALUES(?,?,?,?,?,?)",
                (batch_id, new_version, node_path, amount, idem_key or "", _now()),
            )
            # 仅在计划上打确认标记, 数字保持不变(老分法留得住)
            old_index[node_path]["confirmed"] = True

            self._conn.execute(
                "UPDATE batches SET version=?, plan_json=? WHERE id=?",
                (new_version, json.dumps(old_plan, ensure_ascii=False), batch_id),
            )
            self._record_round(batch_id, new_version, "confirm",
                               {"node_path": node_path, "amount": amount}, old_plan)
            self._conn.commit()

            state = self._public_state(
                self._get_batch_row(batch_id))
            self._record_idempotent(batch_id, idem_key, state)
            self._conn.commit()
            return state, False

    def recompute(self, batch_id, new_total, expected_version, idem_key):
        with self._lock:
            cached = self._stored_idempotent(batch_id, idem_key)
            if cached is not None:
                return cached, True

            row = self._get_batch_row(batch_id)
            if expected_version is not None and expected_version != row["version"]:
                raise ConflictError(
                    "version_conflict",
                    f"版本不符: 请求基于 v{expected_version}, 当前为 v{row['version']}",
                )

            groups = json.loads(row["config_json"])
            old_plan = json.loads(row["plan_json"])
            old_index = index_nodes(old_plan)
            locked = self._locked_map(batch_id)

            try:
                # 仅未确认部分参与重算; 锁定节点保留数量、子树冻结
                new_plan = allocate_tree(groups, new_total, locked)
            except ShortfallError as err:
                # 缺口: 拒绝变更并保留原方案, 仍留痕便于审计
                detail = {
                    "requested_total": new_total,
                    "rejected": True,
                    "reason": "shortfall",
                    "node_path": err.path,
                    "reserved": err.reserved,
                    "available": err.available,
                    "gap": err.gap,
                }
                self._record_round(batch_id, row["version"], "recompute_rejected",
                                   detail, old_plan)
                self._conn.commit()
                raise
            new_plan = self._merge_locked(new_plan, old_index)

            new_version = row["version"] + 1
            self._conn.execute(
                "UPDATE batches SET total=?, version=?, plan_json=? WHERE id=?",
                (new_total, new_version, json.dumps(new_plan, ensure_ascii=False), batch_id),
            )
            self._record_round(batch_id, new_version, "recompute",
                               {"total": new_total, "new_total": new_total}, new_plan)
            self._conn.commit()

            state = self._public_state(self._get_batch_row(batch_id))
            self._record_idempotent(batch_id, idem_key, state)
            self._conn.commit()
            return state, False

    # ---------- 查询 ----------
    def get_batch(self, batch_id):
        with self._lock:
            return self._public_state(self._get_batch_row(batch_id))

    def list_rounds(self, batch_id):
        with self._lock:
            self._get_batch_row(batch_id)
            rows = self._conn.execute(
                "SELECT version, action, detail_json, plan_json, created_at"
                " FROM rounds WHERE batch_id=? ORDER BY id",
                (batch_id,),
            ).fetchall()
            return [{
                "version": r["version"],
                "action": r["action"],
                "detail": json.loads(r["detail_json"]),
                "plan": json.loads(r["plan_json"]),
                "created_at": r["created_at"],
            } for r in rows]

    def list_confirmations(self, batch_id):
        with self._lock:
            self._get_batch_row(batch_id)
            rows = self._conn.execute(
                "SELECT version, node_path, amount, idempotency_key, created_at"
                " FROM confirmations WHERE batch_id=? ORDER BY id",
                (batch_id,),
            ).fetchall()
            return [dict(r) for r in rows]
