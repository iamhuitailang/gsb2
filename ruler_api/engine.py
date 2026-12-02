"""虚拟标尺刻度核对接口。

双时间轴模型:
- ``valid_from/valid_to``: 刻度适用的*实际测量日*闭区间;
- ``known_on``: 该刻度被录入/知悉的日期(更正生效的"认知时间")。

同把尺的刻度只追加、不修改、不删除。新刻度可以只覆盖旧区间的一小段,
重叠处在解析时由追加顺序(seq)靠后的刻度胜出, 未被盖到的两边仍沿用旧系数。
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any, Iterable

DATE_FORMAT = "%Y-%m-%d"


class DomainError(ValueError):
    """领域校验错误, 由 HTTP 层映射为 400。"""


def parse_date(value: Any, field: str = "date") -> date:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    if not isinstance(value, str):
        raise DomainError(f"{field} 必须是 YYYY-MM-DD 日期字符串")
    try:
        return date.fromisoformat(value.strip())
    except ValueError as exc:
        raise DomainError(f"{field} 日期格式无效: {value!r}, 需要 YYYY-MM-DD") from exc


def parse_decimal(value: Any, field: str = "数值", *, positive: bool = False) -> Decimal:
    if isinstance(value, Decimal):
        d = value
    elif isinstance(value, bool):
        raise DomainError(f"{field} 不能是布尔值")
    elif isinstance(value, (int, float, str)):
        try:
            d = Decimal(str(value).strip())
        except (InvalidOperation, AttributeError) as exc:
            raise DomainError(f"{field} 不是合法数字: {value!r}") from exc
    else:
        raise DomainError(f"{field} 必须是数字")
    if not d.is_finite():
        raise DomainError(f"{field} 必须是有限数字")
    if positive and d <= 0:
        raise DomainError(f"{field} 必须大于 0")
    return d


def iso(d: date) -> str:
    return d.isoformat()


@dataclass(frozen=True)
class ScaleItem:
    """批次中的一条刻度追加项(测量日闭区间 + 系数 + 知悉日)。"""

    valid_from: date
    valid_to: date
    coefficient: Decimal
    known_on: date

    @classmethod
    def from_dict(cls, raw: dict[str, Any], default_known_on: date) -> "ScaleItem":
        vf = parse_date(raw.get("valid_from"), "valid_from")
        vt = parse_date(raw.get("valid_to"), "valid_to")
        if vf > vt:
            raise DomainError(f"刻度区间起止颠倒: valid_from={vf} > valid_to={vt}")
        coef = parse_decimal(raw.get("coefficient"), "coefficient", positive=True)
        known = raw.get("known_on")
        known_on = parse_date(known, "known_on") if known is not None else default_known_on
        return cls(valid_from=vf, valid_to=vt, coefficient=coef, known_on=known_on)


# 段落(dict)的标准字段见 store._segment_row; 引擎只依赖以下键:
# id, seq, valid_from(date), valid_to(date), coefficient(Decimal), known_on(date)


def interval_overlap(
    a_from: date, a_to: date, b_from: date, b_to: date
) -> tuple[date, date] | None:
    """两个闭区间的交集; 无交集返回 None。"""
    lo = max(a_from, b_from)
    hi = min(a_to, b_to)
    return (lo, hi) if lo <= hi else None


def resolve_winner(
    segments: Iterable[dict[str, Any]],
    measured_on: date,
    known_on: date | None = None,
) -> dict[str, Any] | None:
    """解析某个测量日在指定知悉日能看到的胜出刻度。

    先按知悉日过滤(``known_on <= known_on`` 参数; None 表示不限),
    重叠时以追加序号 ``seq`` 最大者(最晚追加的更正)为准。
    """
    candidates = [
        s
        for s in segments
        if s["valid_from"] <= measured_on <= s["valid_to"]
        and (known_on is None or s["known_on"] <= known_on)
    ]
    if not candidates:
        return None
    return max(candidates, key=lambda s: s["seq"])


def interpret(
    raw_value: Decimal,
    measured_on: date,
    segments: Iterable[dict[str, Any]],
    known_on: date | None = None,
) -> dict[str, Any]:
    """把原读数解释为校准值。无刻度覆盖时返回 uncalibrated, 值仍为原值。"""
    segments = list(segments)
    winner = resolve_winner(segments, measured_on, known_on)
    if winner is None:
        return {
            "status": "uncalibrated",
            "coefficient": None,
            "value": raw_value,
            "source_segment_id": None,
            "source_known_on": None,
            "visible_segment_ids": [],
        }
    candidates = [
        s["id"]
        for s in segments
        if s["valid_from"] <= measured_on <= s["valid_to"]
        and (known_on is None or s["known_on"] <= known_on)
    ]
    return {
        "status": "calibrated",
        "coefficient": winner["coefficient"],
        "value": raw_value * winner["coefficient"],
        "source_segment_id": winner["id"],
        "source_known_on": winner["known_on"],
        "visible_segment_ids": sorted(candidates, key=lambda sid: next(
            s["seq"] for s in segments if s["id"] == sid
        )),
    }


def effective_intervals(
    segments: Iterable[dict[str, Any]], as_of: date | None = None
) -> list[dict[str, Any]]:
    """把刻度集合折叠成互不重叠的有效区间(当前认可的系数时间线)。

    用所有区间端点做扫描线, 每个单元格内胜出刻度恒定, 相邻同胜出者合并。
    """
    visible = [
        s for s in segments if as_of is None or s["known_on"] <= as_of
    ]
    if not visible:
        return []

    points: set[int] = set()
    for s in visible:
        points.add(s["valid_from"].toordinal())
        points.add((s["valid_to"] + timedelta(days=1)).toordinal())
    ordered = sorted(points)

    intervals: list[dict[str, Any]] = []
    for lo_ord, hi_ord in zip(ordered, ordered[1:]):
        cell_day = date.fromordinal(lo_ord)
        winner = resolve_winner(visible, cell_day, None)
        if winner is None:
            continue
        start = date.fromordinal(lo_ord)
        end = date.fromordinal(hi_ord - 1)
        if (
            intervals
            and intervals[-1]["source_segment_id"] == winner["id"]
            and intervals[-1]["valid_to"] + timedelta(days=1) == start
        ):
            intervals[-1]["valid_to"] = end
        else:
            intervals.append(
                {
                    "valid_from": start,
                    "valid_to": end,
                    "coefficient": winner["coefficient"],
                    "source_segment_id": winner["id"],
                    "source_known_on": winner["known_on"],
                }
            )
    return intervals


def find_conflicts(
    items: Iterable[ScaleItem | dict[str, Any]],
    concurrent_segments: Iterable[dict[str, Any]],
) -> list[dict[str, Any]]:
    """计算拟提交项与"base 之后已生效的他人刻度"的测量区间冲突范围。

    返回合并后的不相交冲突范围, 并附带每段交集的当事方明细。
    """
    item_list = list(items)
    seg_list = list(concurrent_segments)
    details: list[dict[str, Any]] = []
    raw_ranges: list[tuple[date, date]] = []

    for idx, it in enumerate(item_list):
        if isinstance(it, ScaleItem):
            f, t, coef, known = it.valid_from, it.valid_to, it.coefficient, it.known_on
        else:
            f, t, coef, known = (
                it["valid_from"],
                it["valid_to"],
                it["coefficient"],
                it.get("known_on"),
            )
        for s in seg_list:
            overlap = interval_overlap(f, t, s["valid_from"], s["valid_to"])
            if overlap is None:
                continue
            lo, hi = overlap
            raw_ranges.append((lo, hi))
            details.append(
                {
                    "item_index": idx,
                    "proposed_valid_from": f,
                    "proposed_valid_to": t,
                    "proposed_coefficient": coef,
                    "proposed_known_on": known,
                    "range_from": lo,
                    "range_to": hi,
                    "against_segment_id": s["id"],
                    "against_batch_id": s.get("batch_id"),
                    "against_coefficient": s["coefficient"],
                    "against_known_on": s["known_on"],
                }
            )

    if not raw_ranges:
        return []

    # 合并所有相交/相邻的冲突区间
    merged: list[list[date]] = []
    for lo, hi in sorted(raw_ranges, key=lambda r: (r[0].toordinal(), r[1].toordinal())):
        if merged and lo <= merged[-1][1] + timedelta(days=1):
            merged[-1][1] = max(merged[-1][1], hi)
        else:
            merged.append([lo, hi])

    ranges = [
        {
            "valid_from": lo,
            "valid_to": hi,
            "days": (hi - lo).days + 1,
            "details": [
                d
                for d in details
                if d["range_from"] <= hi and d["range_to"] >= lo
            ],
        }
        for lo, hi in merged
    ]
    return ranges


def _proposed_segment(item: ScaleItem, seq: int, temp_id: str) -> dict[str, Any]:
    return {
        "id": temp_id,
        "seq": seq,
        "valid_from": item.valid_from,
        "valid_to": item.valid_to,
        "coefficient": item.coefficient,
        "known_on": item.known_on,
        "batch_id": None,
        "version_at_apply": None,
    }


def build_preview(
    existing_segments: list[dict[str, Any]],
    readings: list[dict[str, Any]],
    items: list[ScaleItem],
    base_version: int | None,
    current_version: int,
) -> dict[str, Any]:
    """生成批次预览: 生效前后的有效时间线、新边界、受影响读数与漂移冲突。"""
    max_seq = max((s["seq"] for s in existing_segments), default=0)
    proposed = [
        _proposed_segment(it, max_seq + i + 1, f"preview-item-{i}")
        for i, it in enumerate(items)
    ]
    after_segments = existing_segments + proposed

    before_intervals = effective_intervals(existing_segments)
    after_intervals = effective_intervals(after_segments)

    # 受影响读数: 测量日落在任一拟追加区间内的读数, 逐一给出前后解释。
    affected: list[dict[str, Any]] = []
    covered_days: set[date] = set()
    for it in items:
        cur = it.valid_from
        while cur <= it.valid_to:
            covered_days.add(cur)
            cur += timedelta(days=1)

    for r in readings:
        if r["measured_on"] not in covered_days:
            continue
        before = interpret(r["raw_value"], r["measured_on"], existing_segments)
        after = interpret(r["raw_value"], r["measured_on"], after_segments)
        changed = (
            before["status"] != after["status"]
            or (before["coefficient"] is None) != (after["coefficient"] is None)
            or (
                before["coefficient"] is not None
                and after["coefficient"] is not None
                and before["coefficient"] != after["coefficient"]
            )
        )
        affected.append(
            {
                "reading_id": r["id"],
                "raw_value": r["raw_value"],
                "measured_on": r["measured_on"],
                "recorded_on": r.get("recorded_on"),
                "before": _interpret_json(before),
                "after": _interpret_json(after),
                "changed": changed,
                "change_kind": _change_kind(before, after),
            }
        )

    # 中间边界: 每个拟追加区间的两个切换点(生效日 / 校正段结束次日),
    # 标注折叠后时间线在该点左右两侧的系数。
    boundaries: list[dict[str, Any]] = []
    for idx, it in enumerate(items):
        points = [
            (it.valid_from, "range_start", "校正区间生效日"),
            (it.valid_to + timedelta(days=1), "range_end_next_day", "校正区间结束后的首个测量日"),
        ]
        for point, role, label in points:
            left = interpret(
                Decimal(1), point - timedelta(days=1), after_segments
            )
            right = interpret(Decimal(1), point, after_segments)
            boundaries.append(
                {
                    "date": point,
                    "role": role,
                    "label": label,
                    "item_index": idx,
                    "left_date": point - timedelta(days=1),
                    "left_coefficient": left["coefficient"],
                    "left_source_segment_id": left["source_segment_id"],
                    "right_coefficient": right["coefficient"],
                    "right_source_segment_id": right["source_segment_id"],
                }
            )

    # 被盖到的旧区间残留段(两边仍沿原值)
    retained_pieces: list[dict[str, Any]] = []
    for iv in after_intervals:
        src = next((s for s in proposed if s["id"] == iv["source_segment_id"]), None)
        if src is None:
            # 折叠后归属旧刻度的段, 找出它对应哪个旧刻度以及是否被拟追加项盖过
            old = next(
                (s for s in existing_segments if s["id"] == iv["source_segment_id"]),
                None,
            )
            if old is not None and any(
                interval_overlap(old["valid_from"], old["valid_to"], it.valid_from, it.valid_to)
                for it in items
            ):
                retained_pieces.append(
                    {
                        "segment_id": old["id"],
                        "valid_from": iv["valid_from"],
                        "valid_to": iv["valid_to"],
                        "coefficient": iv["coefficient"],
                        "reason": "旧区间未被更正覆盖的部分, 仍沿用原系数",
                    }
                )

    preview: dict[str, Any] = {
        "base_version": base_version,
        "current_version": current_version,
        "items": [_item_json(it) for it in items],
        "before_intervals": [_interval_json(iv) for iv in before_intervals],
        "after_intervals": [_interval_json(iv) for iv in after_intervals],
        "boundaries": [_boundary_json(b) for b in boundaries],
        "retained_pieces": [
            {
                "segment_id": p["segment_id"],
                "valid_from": iso(p["valid_from"]),
                "valid_to": iso(p["valid_to"]),
                "coefficient": p["coefficient"],
                "reason": p["reason"],
            }
            for p in retained_pieces
        ],
        "affected_readings": [_affected_json(a) for a in affected],
        "affected_count": len(affected),
        "changed_count": sum(1 for a in affected if a["changed"]),
        "drift_conflicts": [],
    }

    if base_version is not None and base_version != current_version:
        newer = [
            s for s in existing_segments if (s.get("version_at_apply") or 0) > base_version
        ]
        conflicts = find_conflicts(items, newer)
        preview["drift_conflicts"] = _conflicts_json(conflicts)
        preview["stale_base"] = True
    else:
        preview["stale_base"] = False

    return preview


def _change_kind(before: dict[str, Any], after: dict[str, Any]) -> str:
    if before["status"] == "uncalibrated" and after["status"] == "calibrated":
        return "newly_calibrated"
    if before["coefficient"] == after["coefficient"]:
        return "unchanged"
    return "coefficient_corrected"


def _interpret_json(iv: dict[str, Any]) -> dict[str, Any]:
    return {
        "status": iv["status"],
        "coefficient": iv["coefficient"],
        "value": iv["value"],
        "source_segment_id": iv["source_segment_id"],
        "source_known_on": iv["source_known_on"],
        "visible_segment_ids": iv["visible_segment_ids"],
    }


def _interval_json(iv: dict[str, Any]) -> dict[str, Any]:
    return {
        "valid_from": iso(iv["valid_from"]),
        "valid_to": iso(iv["valid_to"]),
        "coefficient": iv["coefficient"],
        "source_segment_id": iv["source_segment_id"],
        "source_known_on": iso(iv["source_known_on"])
        if isinstance(iv["source_known_on"], date)
        else iv["source_known_on"],
    }


def _boundary_json(b: dict[str, Any]) -> dict[str, Any]:
    return {
        "date": iso(b["date"]),
        "role": b["role"],
        "label": b["label"],
        "item_index": b["item_index"],
        "left_date": iso(b["left_date"]),
        "left_coefficient": b["left_coefficient"],
        "left_source_segment_id": b["left_source_segment_id"],
        "right_date": iso(b["date"]),
        "right_coefficient": b["right_coefficient"],
        "right_source_segment_id": b["right_source_segment_id"],
    }


def _item_json(it: ScaleItem) -> dict[str, Any]:
    return {
        "valid_from": iso(it.valid_from),
        "valid_to": iso(it.valid_to),
        "coefficient": it.coefficient,
        "known_on": iso(it.known_on),
    }


def _affected_json(a: dict[str, Any]) -> dict[str, Any]:
    return {
        "reading_id": a["reading_id"],
        "raw_value": a["raw_value"],
        "measured_on": iso(a["measured_on"]),
        "recorded_on": iso(a["recorded_on"]) if isinstance(a.get("recorded_on"), date) else a.get("recorded_on"),
        "changed": a["changed"],
        "change_kind": a["change_kind"],
        "before": _interpret_json(a["before"]),
        "after": _interpret_json(a["after"]),
    }


def _conflicts_json(ranges: list[dict[str, Any]]) -> list[dict[str, Any]]:
    out = []
    for r in ranges:
        out.append(
            {
                "valid_from": iso(r["valid_from"]),
                "valid_to": iso(r["valid_to"]),
                "days": r["days"],
                "details": [
                    {
                        "item_index": d["item_index"],
                        "proposed_coefficient": d["proposed_coefficient"],
                        "proposed_known_on": iso(d["proposed_known_on"])
                        if isinstance(d["proposed_known_on"], date)
                        else d["proposed_known_on"],
                        "range_from": iso(d["range_from"]),
                        "range_to": iso(d["range_to"]),
                        "against_segment_id": d["against_segment_id"],
                        "against_batch_id": d["against_batch_id"],
                        "against_coefficient": d["against_coefficient"],
                        "against_known_on": iso(d["against_known_on"])
                        if isinstance(d["against_known_on"], date)
                        else d["against_known_on"],
                    }
                    for d in r["details"]
                ],
            }
        )
    return out
