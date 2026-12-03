"""虚构示例数据。

队名取自《山海经》神兽，纯虚构：
麒麟、白泽、毕方、重明。

两种预设：
- four ：四队，首轮 sf1 麒麟 vs 白泽、sf2 毕方 vs 重明，
         胜者进 final，败者进 third（名次场）。
- bye  ：三队 + 一个预设空位。sf2 毕方 vs 空位，空位规则生效一次后
         毕方不战而进 final，同时 sf2 的败者槽位产出“空来源”，
         名次场 third 的 b 槽解析为空。
"""
from __future__ import annotations

import json
import sqlite3

from .db import write_tx
from .timeutil import now_iso

TEAMS_FOUR = [
    ("t_qilin", "麒麟"),
    ("t_baize", "白泽"),
    ("t_bifang", "毕方"),
    ("t_chongming", "重明"),
]

TEAMS_BYE = [
    ("t_qilin", "麒麟"),
    ("t_baize", "白泽"),
    ("t_bifang", "毕方"),
]


def _direct(team_id: str) -> str:
    return json.dumps({"type": "direct", "team_id": team_id}, ensure_ascii=False)


def _empty() -> str:
    return json.dumps({"type": "empty"}, ensure_ascii=False)


def _derived(match_id: str, slot: str) -> str:
    return json.dumps(
        {"type": "derived", "match_id": match_id, "slot": slot},
        ensure_ascii=False,
    )


def reset_bracket(conn: sqlite3.Connection, preset: str = "four") -> None:
    """清空并重建示例签表。"""
    if preset not in ("four", "bye"):
        raise ValueError(f"未知预设: {preset}（可选 four / bye）")

    with write_tx(conn):
        conn.execute("DELETE FROM idempotency")
        conn.execute("DELETE FROM corrections")
        conn.execute("DELETE FROM bye_events")
        conn.execute("DELETE FROM results")
        conn.execute("DELETE FROM matches")
        conn.execute("DELETE FROM teams")
        conn.execute("DELETE FROM bracket_meta")
        ts = now_iso()

        teams = TEAMS_FOUR if preset == "four" else TEAMS_BYE
        for tid, name in teams:
            conn.execute(
                "INSERT INTO teams(id, name, created_at) VALUES (?,?,?)",
                (tid, name, ts),
            )

        if preset == "four":
            matches = [
                ("sf1", "首轮", "麒麟 vs 白泽", 1, _direct("t_qilin"), _direct("t_baize"), 0),
                ("sf2", "首轮", "毕方 vs 重明", 2, _direct("t_bifang"), _direct("t_chongming"), 0),
                ("final", "决胜场", "首轮胜者对决", 3,
                 _derived("sf1", "winner"), _derived("sf2", "winner"), 0),
                ("third", "名次场", "首轮败者对决", 4,
                 _derived("sf1", "loser"), _derived("sf2", "loser"), 0),
            ]
        else:
            matches = [
                ("sf1", "首轮", "麒麟 vs 白泽", 1, _direct("t_qilin"), _direct("t_baize"), 0),
                ("sf2", "首轮", "毕方 vs 空位", 2, _direct("t_bifang"), _empty(), 0),
                ("final", "决胜场", "首轮胜者对决", 3,
                 _derived("sf1", "winner"), _derived("sf2", "winner"), 0),
                ("third", "名次场", "首轮败者对决", 4,
                 _derived("sf1", "loser"), _derived("sf2", "loser"), 0),
            ]

        for mid, rnd, name, ord_, sa, sb, is_bye in matches:
            conn.execute(
                "INSERT INTO matches(id, round, name, ord, slot_a, slot_b, is_bye, created_at)"
                " VALUES (?,?,?,?,?,?,?,?)",
                (mid, rnd, name, ord_, sa, sb, is_bye, ts),
            )

        conn.execute(
            "INSERT INTO bracket_meta(id, version, preset, created_at) VALUES (1,1,?,?)",
            (preset, ts),
        )
