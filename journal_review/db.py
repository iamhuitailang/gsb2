"""SQLite 连接与建表脚本。

并发说明：
- 数据库开启 WAL，读写互不长期阻塞；
- 每个进程/线程使用自己的连接；
- 所有写事务以 ``BEGIN IMMEDIATE`` 开始，把“检查状态 + 写入”串成原子操作；
- ``busy_timeout`` 让短暂锁竞争自动等待，而不是立刻报错。
"""

from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Union

PathLike = Union[str, Path]

SCHEMA = """
CREATE TABLE IF NOT EXISTS articles (
    article_id  TEXT PRIMARY KEY,
    title       TEXT NOT NULL,
    created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS versions (
    version_id   TEXT PRIMARY KEY,          -- 如 art-autumn-v1
    article_id   TEXT NOT NULL REFERENCES articles(article_id),
    seq          INTEGER NOT NULL,          -- 版本序号，1 = 最初审校版
    label        TEXT NOT NULL,
    note         TEXT,
    created_at   TEXT NOT NULL,
    UNIQUE (article_id, seq)
);

CREATE TABLE IF NOT EXISTS paragraphs (
    version_id TEXT NOT NULL REFERENCES versions(version_id),
    pid        TEXT NOT NULL,               -- 跨版本稳定的段落标识（同一逻辑段落）
    ord        INTEGER NOT NULL,            -- 该版本内的位置（从 0 开始）
    text       TEXT NOT NULL,
    PRIMARY KEY (version_id, pid)
);
CREATE INDEX IF NOT EXISTS idx_paragraphs_version_ord
    ON paragraphs(version_id, ord);

-- 一份审校记录对应“某版本 + 某演示身份”，交回前 status=draft，内容互不可见
CREATE TABLE IF NOT EXISTS reviews (
    review_id    TEXT PRIMARY KEY,
    article_id   TEXT NOT NULL REFERENCES articles(article_id),
    version_id   TEXT NOT NULL REFERENCES versions(version_id),
    reviewer     TEXT NOT NULL,             -- 简单演示身份，如 reviewer-a
    display_name TEXT NOT NULL,
    status       TEXT NOT NULL DEFAULT 'draft'
                 CHECK (status IN ('draft', 'submitted')),
    created_at   TEXT NOT NULL,
    submitted_at TEXT,
    UNIQUE (version_id, reviewer)
);

CREATE TABLE IF NOT EXISTS annotations (
    annotation_id TEXT PRIMARY KEY,
    review_id     TEXT NOT NULL REFERENCES reviews(review_id),
    version_id    TEXT NOT NULL,            -- 意见锚定的版本：未交回的意见也停在原版
    pid           TEXT NOT NULL,            -- 同一版段落标识，比较归组的依据
    kind          TEXT NOT NULL CHECK (kind IN (
                      'delete_paragraph',  -- 删整段
                      'replace_text',      -- 替换区间文字（改词/改句）
                      'delete_text',       -- 删除区间文字
                      'insert_text',       -- 在 offset 处插入
                      'comment',           -- 仅批注，不改正文
                      'keep'               -- 主张保留
                  )),
    start         INTEGER,                  -- 相对该版段落文本的字符偏移
    end           INTEGER,
    anchor        TEXT,                     -- 原始片段（匹配锚点；insert 时为插入点前文）
    proposed      TEXT,                     -- 建议文字（替换/插入内容）
    note          TEXT,
    created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_annotations_version_pid
    ON annotations(version_id, pid);
CREATE INDEX IF NOT EXISTS idx_annotations_review
    ON annotations(review_id);

-- 待第三个人裁决的片段：同一 pid 下互斥/重叠的意见归为一个片段
CREATE TABLE IF NOT EXISTS fragments (
    fragment_id     TEXT PRIMARY KEY,
    version_id      TEXT NOT NULL,
    pid             TEXT NOT NULL,
    cluster_key     TEXT NOT NULL,          -- 聚类稳定键，保证重复分发不重复建片段
    reason_code     TEXT NOT NULL,
    reason          TEXT NOT NULL,
    annotation_ids  TEXT NOT NULL,          -- JSON 数组：两条（或多条）原始意见
    status          TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'claimed', 'decided')),
    created_at      TEXT NOT NULL,
    claimed_by      TEXT,
    claim_token     TEXT,
    claimed_at      TEXT,
    decided_by      TEXT,
    decided_at      TEXT,
    decision_id     TEXT,
    UNIQUE (version_id, cluster_key)
);
CREATE INDEX IF NOT EXISTS idx_fragments_version_status
    ON fragments(version_id, status);

-- 第三次裁决结果；submission_id（提交编号）唯一，是防重复的硬约束
CREATE TABLE IF NOT EXISTS decisions (
    decision_id           TEXT PRIMARY KEY,
    submission_id         TEXT NOT NULL UNIQUE,
    fragment_id           TEXT NOT NULL REFERENCES fragments(fragment_id),
    actor                 TEXT NOT NULL,    -- 裁决人演示身份
    choice                TEXT NOT NULL CHECK (choice IN ('a', 'b', 'custom', 'drop')),
    selected_annotation_id TEXT,
    payload               TEXT NOT NULL DEFAULT '{}',  -- JSON：custom_text 等
    rationale             TEXT,
    created_at            TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_decisions_fragment ON decisions(fragment_id);

CREATE TABLE IF NOT EXISTS plan_runs (
    run_id               TEXT PRIMARY KEY,
    article_id           TEXT NOT NULL,
    source_version_id    TEXT NOT NULL,
    target_version_id    TEXT NOT NULL,
    created_at           TEXT NOT NULL,
    summary              TEXT NOT NULL DEFAULT '{}'
);

-- 每次合并对每条计划项的处置留痕，重启后可核对
CREATE TABLE IF NOT EXISTS applied_items (
    apply_id             TEXT PRIMARY KEY,
    run_id               TEXT,
    article_id           TEXT NOT NULL,
    source_version_id    TEXT NOT NULL,
    target_version_id    TEXT NOT NULL,    -- 合并生成的新版本
    item_key             TEXT NOT NULL,
    pid                  TEXT NOT NULL,
    provenance           TEXT NOT NULL,    -- both / review:reviewer-a / arbiter:chen
    annotation_ids       TEXT NOT NULL,     -- JSON
    fragment_id          TEXT,
    decision_id          TEXT,
    status               TEXT NOT NULL,    -- applied / skipped_moved / skipped_text_conflict ...
    detail               TEXT,
    applied_at           TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_applied_article ON applied_items(article_id);
"""


def connect(db_path: PathLike) -> sqlite3.Connection:
    """打开一个开启 WAL 与外键的连接（autocommit，事务由调用方显式控制）。"""
    path = Path(db_path)
    if path.parent and str(path.parent) not in ("", "."):
        path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), timeout=30.0, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=10000")
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA synchronous=NORMAL")
    return conn


def init_db(db_path: PathLike) -> None:
    """建表（幂等）。"""
    conn = connect(db_path)
    try:
        conn.executescript(SCHEMA)
    finally:
        conn.close()


def remove_db_files(db_path: PathLike) -> None:
    """删除数据库及其 WAL/SHM 旁车文件（样例重建用）。"""
    path = Path(db_path)
    for suffix in ("", "-wal", "-shm"):
        p = Path(str(path) + suffix)
        try:
            p.unlink()
        except FileNotFoundError:
            pass
