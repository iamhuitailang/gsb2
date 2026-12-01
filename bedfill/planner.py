"""底声取材规划: 把一个替换区需要的精确样本数映射到若干参考区间。

核心保证:
1. 拼出的底声长度恰好等于替换区长度 ``end - start`` (样本帧, 不是毫秒);
2. 每个目标帧都来自某个参考文件的某个连续源区间, 左右声道成对拷贝,
   不做单声道拆分/反转, 因此底声的左右关系原样保留;
3. 参考不够长时, 每一次重复/拼接/循环都产生一条 :class:`Piece` 记录,
   重复落点 (目标内偏移 + 输出文件绝对样本位置) 可在 usage 报告里查。
"""
from __future__ import annotations

from dataclasses import dataclass, asdict
from pathlib import Path

import numpy as np

from .spec import Ref, Region, Spec, clamp_fades, ms_to_samples


@dataclass(frozen=True)
class Piece:
    """一段"源区间 -> 目标区间"的精确拷贝映射 (均为帧下标)。"""

    seq: int
    ref_id: str
    ref_path: str
    ref_start: int          # 源文件内起始帧 (含)
    ref_end: int            # 源文件内结束帧 (不含)
    dest_start: int         # 相对替换区起点的目标偏移 (含)
    dest_end: int           # 相对替换区起点的目标偏移 (不含)
    pass_index: int         # 第几轮取材 (0 = 第一次)
    kind: str               # direct | repeat | concat | cycle

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class Boundary:
    """一次重新取料的落点 (拼接缝 / 重复起点)。"""

    dest_offset: int        # 相对替换区起点
    absolute_sample: int    # 在最终输出 wav 中的帧位置
    ref_id: str
    kind: str               # repeat | concat | cycle

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class RegionPlan:
    region: Region
    length: int
    fade_in_req: int
    fade_out_req: int
    fade_in: int
    fade_out: int
    rule: str
    pieces: list[Piece]
    boundaries: list[Boundary]

    @property
    def repeat_boundaries(self) -> list[Boundary]:
        return [b for b in self.boundaries if b.kind in ("repeat", "cycle")]


def _fade_samples(region: Region, spec: Spec, sample_rate: int) -> tuple[int, int, int, int]:
    fi_req = ms_to_samples(
        region.fade_in_ms if region.fade_in_ms is not None else spec.fade_in_ms,
        sample_rate,
    )
    fo_req = ms_to_samples(
        region.fade_out_ms if region.fade_out_ms is not None else spec.fade_out_ms,
        sample_rate,
    )
    fi, fo = clamp_fades(fi_req, fo_req, region.length)
    return fi_req, fo_req, fi, fo


def plan_region(region: Region, spec: Spec, sample_rate: int) -> RegionPlan:
    """为单个替换区生成取材计划 (不读音频数据, 只做下标映射)。"""
    length = region.length
    fi_req, fo_req, fi, fo = _fade_samples(region, spec, sample_rate)
    mat = region.material
    base = spec.base_dir
    pieces: list[Piece] = []
    boundaries: list[Boundary] = []
    seq = 0

    def add_piece(ref: Ref, ref_lo: int, ref_hi: int,
                  dest_lo: int, dest_hi: int, pass_index: int, kind: str) -> None:
        nonlocal seq
        pieces.append(
            Piece(
                seq=seq,
                ref_id=ref.id,
                ref_path=str(ref.path(base).resolve()),
                ref_start=ref_lo,
                ref_end=ref_hi,
                dest_start=dest_lo,
                dest_end=dest_hi,
                pass_index=pass_index,
                kind=kind,
            )
        )
        seq += 1

    def add_boundary(dest_offset: int, ref: Ref, kind: str) -> None:
        boundaries.append(
            Boundary(
                dest_offset=dest_offset,
                absolute_sample=region.start + dest_offset,
                ref_id=ref.id,
                kind=kind,
            )
        )

    if mat.mode == "repeat_ref":
        ref = spec.refs[mat.ref_id]  # type: ignore[arg-type]
        rl = ref.frames
        dest = 0
        pass_index = 0
        while dest < length:
            take = min(rl, length - dest)
            kind = "direct" if pass_index == 0 else "repeat"
            if pass_index > 0:
                add_boundary(dest, ref, "repeat")
            add_piece(ref, ref.start, ref.start + take, dest, dest + take,
                      pass_index, kind)
            dest += take
            pass_index += 1
        rule = f"repeat_ref:{ref.id} (段长 {rl} 样本, 循环铺满 {length} 样本)"

    else:  # concat_refs
        clip_refs = [spec.refs[rid] for rid in mat.ref_ids]
        total = sum(r.frames for r in clip_refs)
        if not mat.loop and total < length:
            raise ValueError(
                f"替换区 {region.id} 需要 {length} 样本, concat_refs 仅提供 {total} "
                f"样本且 loop=false; 请加长参考或打开 loop"
            )
        dest = 0
        pass_index = 0
        idx = 0
        while dest < length:
            ref = clip_refs[idx]
            rl = ref.frames
            take = min(rl, length - dest)
            if pass_index == 0 and idx == 0:
                kind = "direct"
            elif pass_index == 0:
                kind = "concat"
                add_boundary(dest, ref, "concat")
            else:
                kind = "cycle"
                add_boundary(dest, ref, "cycle")
            add_piece(ref, ref.start, ref.start + take, dest, dest + take,
                      pass_index, kind)
            dest += take
            if take == rl:
                idx += 1
                if idx >= len(clip_refs):
                    idx = 0
                    pass_index += 1
            # take < rl 只可能因为 dest 已到 length, 循环条件退出
        rule = (
            f"concat_refs:[{', '.join(r.id for r in clip_refs)}] "
            f"(合计 {total} 样本, loop={mat.loop})"
        )

    # 自检: 目标区间必须严丝合缝覆盖 [0, length) 且不重叠
    assert pieces[0].dest_start == 0
    assert pieces[-1].dest_end == length
    for a, b in zip(pieces, pieces[1:]):
        assert a.dest_end == b.dest_start, "取材片段目标区间不连续"

    return RegionPlan(
        region=region,
        length=length,
        fade_in_req=fi_req,
        fade_out_req=fo_req,
        fade_in=fi,
        fade_out=fo,
        rule=rule,
        pieces=pieces,
        boundaries=boundaries,
    )


def reconstruct_bed(plan: RegionPlan, ref_audio: dict[str, np.ndarray]) -> np.ndarray:
    """按计划把参考音频拷贝成恰好 length 帧的双声道底声 (int16)。

    ``ref_audio`` 以 Piece.ref_path (绝对路径字符串) 为键。左右声道在同一次
    切片拷贝中一起完成, 因此声道关系与参考完全一致。
    """
    bed = np.empty((plan.length, 2), dtype=np.int16)
    for p in plan.pieces:
        src = ref_audio[p.ref_path]
        bed[p.dest_start:p.dest_end] = src[p.ref_start:p.ref_end]
    return bed
