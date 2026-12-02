"""JSON 序列化: 把领域对象(date/Decimal)转成可直接出网的 JSON 类型。

Decimal 为整数时输出 JSON 数字(如 2、30), 否则输出 float;
需要精确保留系数时, 存储层的快照 JSON 一律使用字符串。
"""

from __future__ import annotations

import json
from datetime import date, datetime
from decimal import Decimal
from typing import Any


def jsonable(obj: Any) -> Any:
    if isinstance(obj, datetime):
        return obj.isoformat(timespec="seconds")
    if isinstance(obj, date):
        return obj.isoformat()
    if isinstance(obj, Decimal):
        if obj == obj.to_integral_value():
            return int(obj)
        return float(obj)
    if isinstance(obj, dict):
        return {str(k): jsonable(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple, set)):
        return [jsonable(v) for v in obj]
    return obj


def dumps_json(obj: Any, *, indent: int | None = None) -> str:
    return json.dumps(jsonable(obj), ensure_ascii=False, indent=indent)
