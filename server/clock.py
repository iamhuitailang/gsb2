"""演示时钟:可设置、可推进,随存储持久化,重启后窗口判定结果一致。"""
from __future__ import annotations

from datetime import datetime, timezone


def parse_ts(value: str) -> datetime:
    dt = datetime.fromisoformat(value)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def fmt_ts(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat()


class DemoClock:
    """完全由外部驱动的时间源;不读系统时钟,保证演示可复跑。"""

    def __init__(self, now: datetime):
        self._now = now

    def now(self) -> datetime:
        return self._now

    def set(self, value: datetime) -> datetime:
        self._now = value
        return self._now

    def advance_minutes(self, minutes: int) -> datetime:
        from datetime import timedelta

        self._now = self._now + timedelta(minutes=minutes)
        return self._now
