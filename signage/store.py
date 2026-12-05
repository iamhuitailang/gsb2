"""状态持久化：JSON 文件 + 原子替换。

每次状态变更后都落盘，因此进程被杀死/重启后，
``pending``（已发指令、等待回执）与 ``succeeded/failed``（已有回应结论）
的操作都能分别恢复。
"""

from __future__ import annotations

import json
import os
import tempfile
from datetime import datetime
from pathlib import Path
from typing import Any


def now_iso() -> str:
    """本地时区的 ISO 时间（带毫秒），便于演示日志阅读。"""
    return datetime.now().astimezone().isoformat(timespec="milliseconds")


def new_id(prefix: str) -> str:
    import uuid

    return f"{prefix}-{uuid.uuid4().hex[:10]}"


def seed_state() -> dict[str, Any]:
    """预置三台虚拟屏幕与两个已校对确认的版本。"""
    ts = now_iso()
    return {
        "schema": 1,
        "meta": {
            "created_at": ts,
            "updated_at": ts,
            "seq": 0,
            "boot_count": 0,
        },
        # 已校对（confirmed=True）的画面版本；营业期间只允许切换到这些版本。
        "versions": {
            "v1": {
                "id": "v1",
                "name": "欢迎画面 · WELCOME",
                "artwork": "welcome_v1.png",
                "checksum": "sha256:seed-welcome-v1",
                "confirmed": True,
                "confirmed_at": ts,
                "note": "开业默认画面，已校对",
            },
            "v2": {
                "id": "v2",
                "name": "楼层导览 · GUIDE",
                "artwork": "guide_v2.png",
                "checksum": "sha256:seed-guide-v2",
                "confirmed": True,
                "confirmed_at": ts,
                "note": "楼层导览画面，已校对",
            },
        },
        # 三台虚拟屏幕，初始都停留在已确认的 v1。
        "screens": {
            "S1": {
                "id": "S1",
                "name": "入口主屏",
                "location": "展厅主入口",
                "actual_version": "v1",
                # 当前仍在等待回执的操作 id；终态后清空。重启后会按操作表修复。
                "active_op_id": None,
                # 最近一次收到成功回执并完成版本切换的时间。
                "last_confirmed_at": None,
                "created_at": ts,
            },
            "S2": {
                "id": "S2",
                "name": "中庭竖屏",
                "location": "中庭",
                "actual_version": "v1",
                "active_op_id": None,
                "last_confirmed_at": None,
                "created_at": ts,
            },
            "S3": {
                "id": "S3",
                "name": "出口指引屏",
                "location": "出口通道",
                "actual_version": "v1",
                "active_op_id": None,
                "last_confirmed_at": None,
                "created_at": ts,
            },
        },
        # 切换操作（每次发起一条；状态机 pending -> succeeded/failed）。
        "operations": {},
        # receipt_id -> 首次处理摘要，用于重复回执幂等。
        "seen_receipts": {},
        # 被拒绝/判定过期的回执审计（屏幕不匹配、旧操作迟到等）。
        "receipt_audit": [],
        # 追加式事件流水，便于演示与核对。
        "events": [],
    }


def atomic_write_json(path: str | Path, obj: dict[str, Any]) -> None:
    """先写临时文件再 os.replace，保证崩溃时状态文件要么旧要么新。"""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(
        dir=str(path.parent), prefix=".state-", suffix=".tmp"
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(obj, f, ensure_ascii=False, indent=2)
            f.write("\n")
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_name, path)
    except BaseException:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def load_or_init(path: str | Path) -> dict[str, Any]:
    """读取状态文件；不存在则写入预置数据并返回。"""
    path = Path(path)
    if path.exists():
        with path.open("r", encoding="utf-8") as f:
            state = json.load(f)
        if not isinstance(state, dict) or "screens" not in state or "versions" not in state:
            raise ValueError(f"状态文件格式不正确: {path}")
        return state
    state = seed_state()
    atomic_write_json(path, state)
    return state


def read_json_file(path: str | Path) -> dict[str, Any]:
    with Path(path).open("r", encoding="utf-8") as f:
        return json.load(f)
