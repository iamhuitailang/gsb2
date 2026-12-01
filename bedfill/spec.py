"""补缝规格 (JSON) 的数据模型与加载。

规格示例见 ``artifacts/demo/demo_spec.json``。所有样本下标都是"帧序号"
(一帧 = 同一时刻的左右两个样本), 区间一律 ``[start, end)`` 左闭右开。

JSON 结构::

    {
      "source": "wind_interview.wav",      // 要剪辑的录音, 相对本 JSON 所在目录
      "sample_rate": 44100,                 // 可选, 写上会校验
      "fade_in_ms": 20,                     // 全局默认左端衔接时长
      "fade_out_ms": 25,                    // 全局默认右端衔接时长
      "output": "wind_interview_filled.wav",// 可选, 输出 wav 名(相对本 JSON)
      "refs": {
        "wind_gap": {"file": "wind_interview.wav", "start": 57500, "end": 69000}
      },
      "regions": [
        {
          "id": "speech_1",
          "start": 14000, "end": 54000,
          "fade_in_ms": 22, "fade_out_ms": 34,   // 可选, 覆盖全局
          "material": {"mode": "repeat_ref", "ref_id": "bed_short"}
        },
        {
          "id": "speech_2",
          "start": 72000, "end": 108000,
          "material": {"mode": "concat_refs",
                       "ref_ids": ["wind_head", "wind_gap"], "loop": true}
        }
      ]
    }
"""
from __future__ import annotations

import json
import math
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any


class SpecError(ValueError):
    """规格文件不合法。"""


@dataclass(frozen=True)
class Ref:
    id: str
    file: str
    start: int
    end: int

    def path(self, base_dir: Path) -> Path:
        p = Path(self.file)
        return p if p.is_absolute() else (base_dir / p)

    @property
    def frames(self) -> int:
        return self.end - self.start


@dataclass(frozen=True)
class Material:
    """底声取材规则。

    - ``repeat_ref``: 把单个参考段从头到尾循环铺满 (参考不够长时产生重复)。
    - ``concat_refs``: 按 ``ref_ids`` 顺序拼接; ``loop=true`` 且总长不够时
      把整条列表循环; ``loop=false`` 时长不够直接报错。
    """

    mode: str
    ref_ids: tuple[str, ...] = ()
    loop: bool = True
    ref_id: str | None = None

    def validate(self, known_refs: dict[str, Ref]) -> None:
        if self.mode == "repeat_ref":
            if not self.ref_id:
                raise SpecError("repeat_ref 必须提供 ref_id")
            if self.ref_id not in known_refs:
                raise SpecError(f"material 引用了不存在的 ref: {self.ref_id}")
            if known_refs[self.ref_id].frames <= 0:
                raise SpecError(f"ref {self.ref_id} 长度必须为正")
        elif self.mode == "concat_refs":
            if not self.ref_ids:
                raise SpecError("concat_refs 必须提供非空 ref_ids")
            for rid in self.ref_ids:
                if rid not in known_refs:
                    raise SpecError(f"material 引用了不存在的 ref: {rid}")
                if known_refs[rid].frames <= 0:
                    raise SpecError(f"ref {rid} 长度必须为正")
        else:
            raise SpecError(f"未知 material.mode: {self.mode!r}")


@dataclass(frozen=True)
class Region:
    id: str
    start: int
    end: int
    material: Material
    fade_in_ms: float | None = None
    fade_out_ms: float | None = None

    @property
    def length(self) -> int:
        return self.end - self.start


@dataclass(frozen=True)
class Spec:
    path: Path
    source: str
    refs: dict[str, Ref] = field(default_factory=dict)
    regions: tuple[Region, ...] = ()
    fade_in_ms: float = 0.0
    fade_out_ms: float = 0.0
    sample_rate: int | None = None
    output: str | None = None

    @property
    def base_dir(self) -> Path:
        return self.path.parent

    def source_path(self) -> Path:
        p = Path(self.source)
        return p if p.is_absolute() else (self.base_dir / p)

    def output_path(self, explicit: str | Path | None = None) -> Path:
        if explicit is not None:
            p = Path(explicit)
            return p if p.is_absolute() else (self.base_dir / p)
        if self.output:
            p = Path(self.output)
            return p if p.is_absolute() else (self.base_dir / p)
        return self.base_dir / f"{self.path.stem}_filled.wav"


def _as_int(obj: dict[str, Any], key: str, where: str) -> int:
    val = obj.get(key)
    if isinstance(val, bool) or not isinstance(val, int):
        raise SpecError(f"{where}.{key} 必须是整数样本下标, 得到 {val!r}")
    return val


def _parse_material(obj: dict[str, Any], where: str) -> Material:
    if not isinstance(obj, dict):
        raise SpecError(f"{where}.material 必须是对象")
    mode = obj.get("mode")
    if mode == "repeat_ref":
        rid = obj.get("ref_id")
        if not isinstance(rid, str) or not rid:
            raise SpecError(f"{where}.material.ref_id 必须是非空字符串")
        return Material(mode=mode, ref_id=rid)
    if mode == "concat_refs":
        ids = obj.get("ref_ids")
        if not isinstance(ids, list) or not ids or not all(isinstance(x, str) for x in ids):
            raise SpecError(f"{where}.material.ref_ids 必须是非空字符串数组")
        return Material(
            mode=mode,
            ref_ids=tuple(ids),
            loop=bool(obj.get("loop", True)),
        )
    raise SpecError(f"{where}.material.mode 非法: {mode!r}")


def load_spec(path: str | Path) -> Spec:
    path = Path(path).resolve()
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise SpecError(f"规格文件不存在: {path}") from None
    except json.JSONDecodeError as e:
        raise SpecError(f"规格 JSON 解析失败 {path}: {e}") from e

    if not isinstance(raw, dict):
        raise SpecError(f"规格根节点必须是对象: {path}")
    source = raw.get("source")
    if not isinstance(source, str) or not source:
        raise SpecError("规格缺少 source (要剪辑的 wav 路径)")

    refs: dict[str, Ref] = {}
    for rid, robj in (raw.get("refs") or {}).items():
        where = f"refs.{rid}"
        if not isinstance(robj, dict):
            raise SpecError(f"{where} 必须是对象")
        ref = Ref(
            id=rid,
            file=str(robj.get("file", source)),
            start=_as_int(robj, "start", where),
            end=_as_int(robj, "end", where),
        )
        if ref.start < 0 or ref.end <= ref.start:
            raise SpecError(f"{where} 区间非法: [{ref.start}, {ref.end})")
        refs[rid] = ref

    regions: list[Region] = []
    seen_ids: set[str] = set()
    for i, robj in enumerate(raw.get("regions") or []):
        where = f"regions[{i}]"
        if not isinstance(robj, dict):
            raise SpecError(f"{where} 必须是对象")
        rid = str(robj.get("id") or f"region_{i}")
        if rid in seen_ids:
            raise SpecError(f"region id 重复: {rid}")
        seen_ids.add(rid)
        start = _as_int(robj, "start", where)
        end = _as_int(robj, "end", where)
        if start < 0 or end <= start:
            raise SpecError(f"{where} ({rid}) 区间非法: [{start}, {end})")
        material = _parse_material(robj.get("material") or {}, where)
        material.validate(refs)
        fade_in = robj.get("fade_in_ms")
        fade_out = robj.get("fade_out_ms")
        regions.append(
            Region(
                id=rid,
                start=start,
                end=end,
                material=material,
                fade_in_ms=None if fade_in is None else float(fade_in),
                fade_out_ms=None if fade_out is None else float(fade_out),
            )
        )

    if not regions:
        raise SpecError("规格至少需要一个 region")

    spec = Spec(
        path=path,
        source=source,
        refs=refs,
        regions=tuple(regions),
        fade_in_ms=float(raw.get("fade_in_ms", 0.0) or 0.0),
        fade_out_ms=float(raw.get("fade_out_ms", 0.0) or 0.0),
        sample_rate=raw.get("sample_rate"),
        output=raw.get("output"),
    )

    # 替换区必须两两不相交 (允许相邻, 但 [a.start,a.end) 与 [b.start,b.end)
    # 不能有重叠); 近距对照靠的就是区间之间保留未选中样本。
    ordered = sorted(spec.regions, key=lambda r: r.start)
    for a, b in zip(ordered, ordered[1:]):
        if b.start < a.end:
            raise SpecError(
                f"替换区重叠: {a.id} [{a.start},{a.end}) 与 {b.id} [{b.start},{b.end}); "
                "本工具要求替换区互不相交"
            )
    return spec


def ms_to_samples(ms: float, sample_rate: int) -> int:
    return int(round(max(0.0, float(ms)) * sample_rate / 1000.0))


def clamp_fades(
    req_in: int, req_out: int, length: int
) -> tuple[int, int]:
    """把两端淡化样本数收敛到替换区长度内, 保证 fi+fo <= length。

    需求 3 的关键: 衔接淡化只在替换区内部发生, 不会借到区外的未选中样本。
    若两端请求之和超过区长, 按比例压缩 (各端保留相对长短)。
    不足 2 个样本的淡化没有混合意义, 归零。
    """
    req_in = max(0, req_in)
    req_out = max(0, req_out)
    if req_in + req_out <= length:
        fi, fo = req_in, req_out
    else:
        scale = length / (req_in + req_out) if req_in + req_out else 0.0
        fi = math.floor(req_in * scale)
        fo = length - fi
    if fi < 2:
        fi = 0
    if fo < 2:
        fo = 0
    # 再保险一次
    if fi + fo > length:
        fo = length - fi
    return fi, fo
