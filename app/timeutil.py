from datetime import datetime, timezone


def now_iso() -> str:
    """统一 UTC 时间戳，重启后仍可按时间排序审计。"""
    return datetime.now(timezone.utc).isoformat(timespec="seconds")
