/**
 * 走线（可拐弯折线）上的可读性分析。
 *
 * 重算策略（对应需求 4）：
 *  - 走线按拐点之间的"段"独立重采样，每段以 两端点id+坐标+场景配置
 *    生成签名并缓存该段各采样点的可读判定；
 *  - 一段被改动后仅该段签名失效、重新计算，其余段直接复用缓存的测量；
 *  - 可读 s 区间与"第一次看到的位置"由全量采样标志重新汇总（纯推导，
 *    成本很低），边界处再做二分细化。
 */

import { Board, Booth, EPS, LEGIBILITY_RULES, RouteNode, Vec, dist, lerp } from './geometry';
import { evaluateAt } from './legibility';
import { Interval } from './visibility';

export interface RouteSample {
  /** 距走线起点的累计长度（cm） */
  s: number;
  pos: Vec;
  /** 所属段序号（拐点 i -> i+1） */
  segmentIndex: number;
  /** 段内比例 */
  tInSegment: number;
}

export interface BoardRouteResult {
  boardId: string;
  /** 走线上是否存在可读位置 */
  readable: boolean;
  /** 走线参数 s 上的可读区间（已合并） */
  readableSRanges: Interval[];
  /** 第一次可读的走线位置；全程不可读为 null */
  firstSeen: { s: number; pos: Vec } | null;
  /** 可读区间覆盖的走线总长度（cm） */
  readableRouteLengthCm: number;
}

export interface RouteAnalysis {
  samples: RouteSample[];
  perBoard: BoardRouteResult[];
  totalLengthCm: number;
}

export interface RouteSegmentInfo {
  index: number;
  from: RouteNode;
  to: RouteNode;
  lengthCm: number;
}

export function routeSegments(route: RouteNode[]): RouteSegmentInfo[] {
  const out: RouteSegmentInfo[] = [];
  for (let i = 0; i < route.length - 1; i++) {
    out.push({
      index: i,
      from: route[i],
      to: route[i + 1],
      lengthCm: dist(route[i].pos, route[i + 1].pos),
    });
  }
  return out;
}

export function routeTotalLength(route: RouteNode[]): number {
  return routeSegments(route).reduce((acc, s) => acc + s.lengthCm, 0);
}

/** 按累计长度 s 取走线上的点 */
export function pointAtS(route: RouteNode[], s: number): Vec {
  const segs = routeSegments(route);
  let remain = s;
  for (const seg of segs) {
    if (remain <= seg.lengthCm + EPS) {
      const t = seg.lengthCm < EPS ? 0 : remain / seg.lengthCm;
      return lerp(seg.from.pos, seg.to.pos, t);
    }
    remain -= seg.lengthCm;
  }
  return route[route.length - 1].pos;
}

/** 段重采样：保证步长 ≤ sampleStepCm，端点精确落在拐点上 */
function sampleSegment(seg: RouteSegmentInfo, sOffset: number): RouteSample[] {
  const k = Math.max(1, Math.ceil(seg.lengthCm / LEGIBILITY_RULES.sampleStepCm));
  const samples: RouteSample[] = [];
  for (let j = 0; j <= k; j++) {
    const t = j / k;
    samples.push({
      s: sOffset + seg.lengthCm * t,
      pos: lerp(seg.from.pos, seg.to.pos, t),
      segmentIndex: seg.index,
      tInSegment: t,
    });
  }
  return samples;
}

interface CachedSegment {
  signature: string;
  samples: RouteSample[];
  /** boardId -> 该段各采样点是否可读（含端点，相邻段共用点不重复存） */
  readableByBoard: Map<string, boolean[]>;
}

export interface RouteAnalysisCache {
  /** key = `${fromId}>${toId}` */
  segments: Map<string, CachedSegment>;
  configSignature: string;
}

export function createCache(configSignature: string): RouteAnalysisCache {
  return { segments: new Map(), configSignature };
}

function segmentKey(seg: RouteSegmentInfo): string {
  return `${seg.from.id}>${seg.to.id}`;
}

function round(p: Vec): string {
  return `${Math.round(p.x * 100)},${Math.round(p.y * 100)}`;
}

function segmentSignature(seg: RouteSegmentInfo, configSignature: string): string {
  return `${configSignature}|${round(seg.from.pos)}|${round(seg.to.pos)}`;
}

/** 场景配置签名：板/展台几何或字高变化时所有段缓存作废 */
export function configSignature(boards: Board[], booths: Booth[]): string {
  const b = boards
    .map((x) => `${x.id}:${round(x.a)}:${round(x.b)}:${x.letterHeight}`)
    .join('|');
  const z = booths
    .map((x) => `${x.id}:${round(x.center)}:${x.halfWidth}:${x.halfDepth}:${x.angle.toFixed(4)}`)
    .join('|');
  return `B[${b}]Z[${z}]`;
}

function mergeIntervals(intervals: Interval[]): Interval[] {
  if (intervals.length === 0) return [];
  const sorted = [...intervals].sort((a, b) => a.lo - b.lo);
  const merged: Interval[] = [{ ...sorted[0] }];
  for (const iv of sorted.slice(1)) {
    const last = merged[merged.length - 1];
    if (iv.lo <= last.hi + EPS) last.hi = Math.max(last.hi, iv.hi);
    else merged.push({ ...iv });
  }
  return merged;
}

/**
 * 沿走线分析所有板的可读性。
 * 传入上次分析返回的 cache 即可增量重算：未改动段复用，改动段重算。
 */
export function analyzeRoute(
  route: RouteNode[],
  boards: Board[],
  booths: Booth[],
  cache: RouteAnalysisCache,
): { analysis: RouteAnalysis; cache: RouteAnalysisCache } {
  const cfg = configSignature(boards, booths);
  if (cfg !== cache.configSignature) {
    cache = { segments: new Map(), configSignature: cfg };
  }

  const segs = routeSegments(route);
  let sOffset = 0;
  const allSamples: RouteSample[] = [];
  const flagsByBoard = new Map<string, boolean[]>(
    boards.map((b) => [b.id, []]),
  );

  for (const seg of segs) {
    const key = segmentKey(seg);
    const signature = segmentSignature(seg, cfg);
    let cached = cache.segments.get(key);
    if (!cached || cached.signature !== signature) {
      const samples = sampleSegment(seg, sOffset);
      const readableByBoard = new Map<string, boolean[]>();
      for (const board of boards) {
        const flags = samples.map((sm) => {
          const snap = evaluateAt(sm.pos, [board], booths);
          return snap.results[0].readable;
        });
        readableByBoard.set(board.id, flags);
      }
      cached = { signature, samples, readableByBoard };
      cache.segments.set(key, cached);
    }
    // 缓存样本的 s 是按上次偏移存的，输出时平移到当前累计位置
    const sShift = sOffset - cached.samples[0].s;
    for (let i = 0; i < cached.samples.length; i++) {
      const sm = cached.samples[i];
      const sample: RouteSample = {
        s: sm.s + sShift,
        pos: sm.pos,
        segmentIndex: seg.index,
        tInSegment: sm.tInSegment,
      };
      // 相邻段共用拐点：跳过本段起点（上段已收录）
      if (allSamples.length === 0 || i > 0) {
        allSamples.push(sample);
        for (const board of boards) {
          flagsByBoard.get(board.id)!.push(cached.readableByBoard.get(board.id)![i]);
        }
      }
    }
    sOffset += seg.lengthCm;
  }

  const totalLengthCm = sOffset;
  const perBoard: BoardRouteResult[] = boards.map((board) => {
    const flags = flagsByBoard.get(board.id)!;
    const ranges: Interval[] = [];
    let start: number | null = null;
    for (let i = 0; i < allSamples.length; i++) {
      if (flags[i] && start === null) start = allSamples[i].s;
      if (!flags[i] && start !== null) {
        ranges.push({ lo: start, hi: allSamples[i - 1].s });
        start = null;
      }
    }
    if (start !== null) ranges.push({ lo: start, hi: allSamples[allSamples.length - 1].s });
    const readableSRanges = mergeIntervals(ranges);

    let firstSeen: BoardRouteResult['firstSeen'] = null;
    if (readableSRanges.length > 0) {
      const first = readableSRanges[0];
      const sRefined = refineFirstSeen(route, board, booths, first.lo);
      firstSeen = { s: sRefined, pos: pointAtS(route, sRefined) };
    }

    return {
      boardId: board.id,
      readable: readableSRanges.length > 0,
      readableSRanges,
      firstSeen,
      readableRouteLengthCm: readableSRanges.reduce((a, r) => a + (r.hi - r.lo), 0),
    };
  });

  return {
    analysis: { samples: allSamples, perBoard, totalLengthCm },
    cache,
  };
}

/**
 * 二分细化第一次可读的位置。
 * hi 侧已知可读（首个可读采样点），lo 侧为上一个采样点（不可读）或走线起点。
 */
function refineFirstSeen(
  route: RouteNode[],
  board: Board,
  booths: Booth[],
  hi: number,
): number {
  if (hi === 0) return 0;
  const readableAt = (s: number): boolean =>
    evaluateAt(pointAtS(route, s), [board], booths).results[0].readable;
  let lo = Math.max(0, hi - LEGIBILITY_RULES.sampleStepCm);
  // 起点本身可读：第一次看到的位置就是 0
  if (lo === 0 && readableAt(0)) return 0;
  while (hi - lo > LEGIBILITY_RULES.refineToleranceCm) {
    const mid = (lo + hi) / 2;
    if (readableAt(mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}

// ---------------- 折线编辑操作（不可变更新，便于状态管理） ----------------

export function moveNode(route: RouteNode[], nodeId: string, pos: Vec): RouteNode[] {
  return route.map((n) => (n.id === nodeId ? { ...n, pos } : n));
}

/** 在某段上距 from 节点给定比例处插入拐点 */
export function insertNode(
  route: RouteNode[],
  segmentIndex: number,
  t: number,
  newId: string,
): RouteNode[] {
  const seg = route.slice(segmentIndex, segmentIndex + 2);
  if (seg.length !== 2) return route;
  const node: RouteNode = {
    id: newId,
    pos: lerp(seg[0].pos, seg[1].pos, t),
  };
  return [...route.slice(0, segmentIndex + 1), node, ...route.slice(segmentIndex + 1)];
}

export function removeNode(route: RouteNode[], nodeId: string): RouteNode[] {
  if (route.length <= 2) return route; // 至少保留两个端点
  return route.filter((n) => n.id !== nodeId);
}
