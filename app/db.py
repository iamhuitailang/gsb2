"""存储层：SQLite 表结构与连接管理。

只依赖标准库。数据文件默认放在本地 data/bracket.db（已被 .gitignore 忽略）。
所有写操作都在 `BEGIN IMMEDIATE` 事务里完成，SQLite 写锁把并发更正串行化，
配合 bracket_meta.version 实现乐观冲突检测。
"""
from __future__ import annotations

import sqlite3
from contextlib import contextmanager
from pathlib import Path

SCHEMA = """
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- 签表整体版本号：任何改动（成绩、撤回、更正、空位生效）都 +1，
-- 客户端做更正时必须带上它读到的版本，旧版本直接冲突。
CREATE TABLE IF NOT EXISTS bracket_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    version INTEGER NOT NULL,
    preset TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS teams (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
);

-- 一场球。slot_a / slot_b 是“身份槽位”而不是队伍：
--   {"type":"direct","team_id":"t_qilin"}           直接报名的队
--   {"type":"empty"}                                预设空位
--   {"type":"derived","match_id":"sf1","slot":"winner"} 上一场胜者/败者
-- 槽位里现在站着谁是“读时解析”的，成绩一旦产生就冻结，不随上游更正移动。
CREATE TABLE IF NOT EXISTS matches (
    id TEXT PRIMARY KEY,
    round TEXT NOT NULL,
    name TEXT NOT NULL,
    ord INTEGER NOT NULL,
    slot_a TEXT NOT NULL,
    slot_b TEXT NOT NULL,
    is_bye INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

-- 成绩永远以 team_id 记录（实际打这场的两个队），
-- 所以哪怕之后签表更正，成绩仍贴在它实际对应的队伍上。
-- is_active = 0 表示已人工撤回，撤回记录保留用于审计。
CREATE TABLE IF NOT EXISTS results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    match_id TEXT NOT NULL REFERENCES matches(id),
    winner_team_id TEXT NOT NULL REFERENCES teams(id),
    loser_team_id TEXT NOT NULL REFERENCES teams(id),
    winner_score INTEGER,
    loser_score INTEGER,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    withdrawn_at TEXT
);

CREATE TABLE IF NOT EXISTS corrections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    match_id TEXT NOT NULL,
    old_winner_team_id TEXT,
    old_loser_team_id TEXT,
    new_winner_team_id TEXT NOT NULL,
    new_loser_team_id TEXT NOT NULL,
    old_winner_score INTEGER,
    old_loser_score INTEGER,
    new_winner_score INTEGER,
    new_loser_score INTEGER,
    before_version INTEGER NOT NULL,
    after_version INTEGER NOT NULL,
    note TEXT,
    created_at TEXT NOT NULL
);

-- 空位生效规则：一条记录代表某场比赛的某个空位被用掉一次。
-- (match_id, slot) 唯一约束保证“只生效一次”。
CREATE TABLE IF NOT EXISTS bye_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    match_id TEXT NOT NULL REFERENCES matches(id),
    slot TEXT NOT NULL CHECK (slot IN ('a', 'b')),
    source_team_id TEXT NOT NULL REFERENCES teams(id),
    created_at TEXT NOT NULL,
    UNIQUE (match_id, slot)
);

-- 幂等键：同一个键重复提交只产生一份成绩。
CREATE TABLE IF NOT EXISTS idempotency (
    key TEXT PRIMARY KEY,
    result_id INTEGER NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_results_match ON results(match_id);
CREATE INDEX IF NOT EXISTS idx_corrections_match ON corrections(match_id);
"""


def connect(db_path: str | Path) -> sqlite3.Connection:
    path = Path(db_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), timeout=10, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA busy_timeout = 10000")
    return conn


def init_schema(conn: sqlite3.Connection) -> None:
    conn.executescript(SCHEMA)
    conn.commit()


@contextmanager
def write_tx(conn: sqlite3.Connection):
    """立即拿写锁的事务；并发更正时第二个请求会在 commit 处收到锁错误。"""
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield
        conn.commit()
    except BaseException:
        conn.rollback()
        raise
