// 模拟引擎：事件应用（含顺序/撤回语义）、夹点布置、快照与对齐比较。
// 纯函数、无 DOM，方便 node --test 直接验证账面数字。

import type {
  ClampDef,
  CompareRow,
  Conflict,
  LayoutResult,
  Piece,
  PlacedPiece,
  SegmentDef,
  Snapshot,
  ThermalEvent,
} from './types.js';

const EPS = 1e-9;

let serial = 0;
function nextSerial(): number {
  serial += 1;
  return serial;
}

/** 测试时重置片段编号计数器 */
export function resetSerial(): void {
  serial = 0;
}

export function segmentOffsets(segments: SegmentDef[]): number[] {
  const offsets: number[] = [];
  let acc = 0;
  for (const s of segments) {
    offsets.push(acc);
    acc += s.length;
  }
  return offsets;
}

export function totalOriginalLength(segments: SegmentDef[]): number {
  return segments.reduce((sum, s) => sum + s.length, 0);
}

/** 初始条：每段一截，材料坐标 = 未变形世界坐标 */
export function initialPieces(segments: SegmentDef[]): Piece[] {
  resetSerial();
  const offsets = segmentOffsets(segments);
  return segments.map((s, i) => {
    const u0 = offsets[i];
    return {
      pieceId: `${s.id}#${nextSerial()}`,
      segmentId: s.id,
      segmentLabel: s.label,
      segU0: 0,
      segU1: s.length,
      u0,
      u1: u0 + s.length,
      originalLength: s.length,
      length: s.length,
      strain: 0,
      events: [],
      colorSlot: s.colorSlot,
    };
  });
}

/** 在材料坐标 u 处把一截切成两截；切在端点外/端点上时原样返回 */
function splitPiece(p: Piece, u: number): Piece[] {
  if (u <= p.u0 + EPS || u >= p.u1 - EPS) return [p];
  const frac = (u - p.u0) / (p.u1 - p.u0);
  const leftOriginal = p.originalLength * frac;
  const rightOriginal = p.originalLength - leftOriginal;
  const leftLength = p.length * frac;
  const rightLength = p.length - leftLength;
  const segSplit = p.segU0 + (p.segU1 - p.segU0) * frac;
  const base: Omit<Piece, 'pieceId' | 'u0' | 'u1' | 'segU0' | 'segU1' | 'originalLength' | 'length'> = {
    segmentId: p.segmentId,
    segmentLabel: p.segmentLabel,
    strain: p.strain,
    events: [], // 两个子截各自持有独立履历，避免共享数组导致重复记账
    colorSlot: p.colorSlot,
  };
  const left: Piece = {
    ...base,
    events: [...p.events],
    pieceId: `${p.segmentId}#${nextSerial()}`,
    segU0: p.segU0,
    segU1: segSplit,
    u0: p.u0,
    u1: u,
    originalLength: leftOriginal,
    length: leftLength,
  };
  const right: Piece = {
    ...base,
    events: [...p.events],
    pieceId: `${p.segmentId}#${nextSerial()}`,
    segU0: segSplit,
    segU1: p.segU1,
    u0: u,
    u1: p.u1,
    originalLength: rightOriginal,
    length: rightLength,
  };
  return [left, right];
}

/** 在材料区间 [r0, r1) 的两端把截切开，区分区间外的截与落在区间内的截 */
function splitPieceAtRange(
  p: Piece,
  r0: number,
  r1: number,
): { outside: Piece[]; inside: Piece[] } {
  const flat = splitPiece(p, r0).flatMap((q) => splitPiece(q, r1));
  const outside: Piece[] = [];
  const inside: Piece[] = [];
  for (const q of flat) {
    if (q.u0 + EPS < r1 && q.u1 > r0 + EPS) inside.push(q);
    else outside.push(q);
  }
  return { outside, inside };
}

/**
 * 按给定顺序依次应用启用的事件。
 *
 * 顺序语义（交叠区按事件列表顺序依次变化）：
 *  - 每个事件先在覆盖区间两端把截切开，只对落在区间内的截生效；
 *    被分开的每截仍带旧编号、段内起点与事件履历；
 *  - strain 事件：覆盖截 length *= (1 + strain)，与顺序无关；
 *  - absolute 事件：总伸缩量 Δ 按各覆盖截"当时长度"占比摊派，
 *    因此与 strain/其它 absolute 事件交叠时，换序会得到不同账面结果；
 *  - 撤回某次事件：从事件列表移除后整条重算，每截仍凭原始材料坐标认回身份。
 */
export function applyEvents(initial: Piece[], events: ThermalEvent[]): Piece[] {
  let pieces = initial.map((p) => ({ ...p, events: [...p.events] }));
  for (const ev of events) {
    if (!ev.enabled) continue;
    const [r0, r1] = ev.range;

    const outside: Piece[] = [];
    const covered: Piece[] = [];
    for (const p of pieces) {
      if (p.u1 <= r0 + EPS || p.u0 >= r1 - EPS) {
        outside.push(p);
        continue;
      }
      const split = splitPieceAtRange(p, r0, r1);
      outside.push(...split.outside);
      covered.push(...split.inside);
    }
    if (covered.length === 0) continue;

    if (ev.kind === 'strain') {
      const e = ev.strain ?? 0;
      for (const p of covered) {
        p.length *= 1 + e;
        p.strain = p.length / p.originalLength - 1;
        p.events.push(ev.id);
      }
    } else {
      // absolute：按当时长度摊派 Δ
      const totalLen = covered.reduce((sum, p) => sum + p.length, 0);
      if (totalLen <= EPS) {
        outside.push(...covered);
        pieces = [...outside].sort((a, b) => a.u0 - b.u0);
        continue;
      }
      const delta = ev.delta ?? 0;
      for (const p of covered) {
        const share = delta * (p.length / totalLen);
        p.length += share;
        p.strain = p.length / p.originalLength - 1;
        p.events.push(ev.id);
      }
    }
    pieces = [...outside, ...covered].sort((a, b) => a.u0 - b.u0);
  }
  return pieces;
}

/** 在夹点材料坐标处切分（夹点可能落在一截中间，切开后两截各自还认得出旧编号） */
export function splitAtClamps(pieces: Piece[], clamps: ClampDef[]): Piece[] {
  const active = clamps.filter((c) => c.enabled).map((c) => c.u);
  let out = pieces;
  for (const u of active) {
    out = out.flatMap((p) => splitPiece(p, u));
  }
  return out;
}

function toPlaced(p: Piece, x0: number): PlacedPiece {
  return { ...p, x0, x1: x0 + p.length };
}

/**
 * 布置夹点后的世界坐标：
 *  0 个夹点：自然拼接，从 x = 0 起；
 *  1 个夹点：该材料坐标钉在 x = u，左右各自朝外伸缩；
 *  2 个夹点：两材料坐标分别钉在 x = u1、x = u2，中间区若要求长度放不下，
 *           留出红色冲突带（明细另列）；放不满则留空隙带。
 */
export function layoutWithClamps(piecesIn: Piece[], clampsIn: ClampDef[]): LayoutResult {
  const clamps = clampsIn
    .filter((c) => c.enabled)
    .map((c) => ({ ...c }))
    .sort((a, b) => a.u - b.u);
  const pieces = splitAtClamps(piecesIn, clamps);
  const conflicts: Conflict[] = [];
  let placed: PlacedPiece[];

  if (clamps.length === 0) {
    let cursor = 0;
    placed = pieces.map((p) => {
      const q = toPlaced(p, cursor);
      cursor = q.x1;
      return q;
    });
  } else if (clamps.length === 1) {
    const c = clamps[0];
    placed = pieces.map((p) => {
      const rel =
        p.u1 <= c.u + EPS
          ? p.u1 - c.u // 夹点左侧：右端（或夹点处）对齐到 x = c.u
          : p.u0 - c.u; // 夹点右侧：左端对齐
      const x0 = p.u1 <= c.u + EPS ? c.u + rel - p.length : c.u + rel;
      return toPlaced(p, x0);
    });
  } else {
    const [c1, c2] = clamps;
    const left = pieces.filter((p) => p.u1 <= c1.u + EPS);
    const middle = pieces.filter((p) => p.u0 + EPS < c2.u && p.u1 > c1.u + EPS);
    const right = pieces.filter((p) => p.u0 >= c2.u - EPS);

    const required = middle.reduce((sum, p) => sum + p.length, 0);
    const available = c2.u - c1.u;
    const gap = required - available;
    if (Math.abs(gap) > EPS) {
      conflicts.push({
        kind: gap > 0 ? 'overflow' : 'slack',
        u0: c1.u,
        u1: c2.u,
        required,
        available,
        gap,
      });
    }

    // 左区：从夹点 1 向左朝外铺
    let cursor = c1.u;
    const placedLeft = [...left].reverse().map((p) => {
      const q = toPlaced(p, cursor - p.length);
      cursor = q.x0;
      return q;
    }).reverse();

    // 中区：从夹点 1 向右铺；放不下时超出的部分用冲突带表达，
    // 片段仍按要求长度画（跨进冲突带），让冲突长度一眼可见。
    let mCursor = c1.u;
    const placedMiddle = middle.map((p) => {
      const q = toPlaced(p, mCursor);
      mCursor = q.x1;
      return q;
    });

    // 右区：从夹点 2 向右朝外铺
    let rCursor = c2.u;
    const placedRight = right.map((p) => {
      const q = toPlaced(p, rCursor);
      rCursor = q.x1;
      return q;
    });

    placed = [...placedLeft, ...placedMiddle, ...placedRight];
  }

  const totalLength = pieces.reduce((sum, p) => sum + p.length, 0);
  const xMin = Math.min(...placed.map((p) => p.x0), 0);
  const xMax = Math.max(...placed.map((p) => p.x1), 0);
  return { placed, conflicts, totalLength, span: xMax - xMin };
}

/** 跑一遍完整场景：初始条 → 按序事件 → 夹点布置 */
export function runScenario(
  segments: SegmentDef[],
  events: ThermalEvent[],
  clamps: ClampDef[],
): { pieces: Piece[]; layout: LayoutResult } {
  const initial = initialPieces(segments);
  const pieces = applyEvents(initial, events);
  const layout = layoutWithClamps(pieces, clamps);
  return { pieces, layout };
}

export function takeSnapshot(
  name: string,
  segments: SegmentDef[],
  events: ThermalEvent[],
  clamps: ClampDef[],
): Snapshot {
  const { pieces, layout } = runScenario(segments, events, clamps);
  return {
    name,
    totalOriginal: totalOriginalLength(segments),
    totalLength: layout.totalLength,
    eventOrder: events.filter((e) => e.enabled).map((e) => e.id),
    clamps: clamps
      .filter((c) => c.enabled)
      .map((c) => ({ id: c.id, label: c.label, u: c.u })),
    pieces,
    layout,
    capturedAt: Date.now(),
  };
}

/**
 * 两次演示按材料坐标对齐：取两边所有切点并集成统一网格，
 * 逐格用"原始长度占比"把当前长度摊回，保证换序/撤回后仍按测点原始身份对齐。
 */
export function compareSnapshots(a: Snapshot, b: Snapshot): CompareRow[] {
  const cuts = new Set<number>();
  for (const s of [a, b]) {
    for (const p of s.pieces) {
      cuts.add(p.u0);
      cuts.add(p.u1);
    }
  }
  const grid = [...cuts].sort((x, y) => x - y);

  const rowAt = (snap: Snapshot, u0: number, u1: number) => {
    const span = u1 - u0;
    let identity = '';
    let slot = 0;
    let length = 0;
    let original = 0;
    for (const p of snap.pieces) {
      if (p.u1 <= u0 + EPS || p.u0 >= u1 - EPS) continue;
      const overlap = Math.min(p.u1, u1) - Math.max(p.u0, u0);
      const frac = overlap / (p.u1 - p.u0);
      identity = p.segmentId;
      slot = p.colorSlot;
      length += p.length * frac;
      original = span; // 网格格宽即原始长度
    }
    return { identity, slot, length, original };
  };

  const rows: CompareRow[] = [];
  for (let i = 0; i < grid.length - 1; i += 1) {
    const u0 = grid[i];
    const u1 = grid[i + 1];
    const ra = rowAt(a, u0, u1);
    const rb = rowAt(b, u0, u1);
    rows.push({
      u0,
      u1,
      originalLength: ra.original,
      identityA: ra.identity,
      identityB: rb.identity,
      slotA: ra.slot,
      slotB: rb.slot,
      lengthA: ra.length,
      lengthB: rb.length,
      delta: rb.length - ra.length,
    });
  }
  return rows;
}

/** 温变折线采样点：材料坐标 u → 累计 ΔT（在事件切点处断开） */
export function temperatureProfile(
  segments: SegmentDef[],
  events: ThermalEvent[],
): { u: number; dT: number }[] {
  const L = totalOriginalLength(segments);
  const cuts = new Set<number>([0, L]);
  for (const ev of events) {
    if (!ev.enabled) continue;
    cuts.add(Math.max(0, Math.min(L, ev.range[0])));
    cuts.add(Math.max(0, Math.min(L, ev.range[1])));
  }
  const grid = [...cuts].sort((a, b) => a - b);
  return grid.map((u) => {
    let dT = 0;
    for (const ev of events) {
      if (!ev.enabled) continue;
      if (u >= ev.range[0] - EPS && u < ev.range[1] - EPS) dT += ev.deltaT;
    }
    return { u, dT };
  });
}
