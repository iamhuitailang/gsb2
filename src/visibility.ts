/**
 * 视线遮挡与展板可见子区间。
 *
 * 基本事实：展板和展台都是固定线段/凸多边形，观察者在走线上连续移动时，
 * 一条视线是否被某条展台边遮挡，等价于两条线段是否相交——这是一个
 * 关于（观察者位置、板上参数 t）的线性符号判定，其真假只可能在共线的
 * 临界处翻转。因此可见 t 区间是若干连续段，用"临界参数 + 中点判定"
 * 即可精确切出，不必对板做密集采样。
 */

import {
  Board,
  Booth,
  EPS,
  Vec,
  boardPointAt,
  boothEdges,
  cross,
  dist,
  dot,
  normalize,
  pointInBooth,
  sub,
} from './geometry';

/** 闭区间 [lo, hi] */
export interface Interval {
  lo: number;
  hi: number;
}

/** 线段 p1->p2 与 p3->p4 是否相交（含端点接触） */
export function segmentsIntersect(p1: Vec, p2: Vec, p3: Vec, p4: Vec): boolean {
  const d1 = cross(sub(p3, p1), sub(p2, p1));
  const d2 = cross(sub(p4, p1), sub(p2, p1));
  const d3 = cross(sub(p1, p3), sub(p4, p3));
  const d4 = cross(sub(p2, p3), sub(p4, p3));
  if (((d1 > EPS && d2 < -EPS) || (d1 < -EPS && d2 > EPS)) &&
      ((d3 > EPS && d4 < -EPS) || (d3 < -EPS && d4 > EPS))) {
    return true;
  }
  return false;
}

/**
 * 视线 observer -> target 是否被展台挡住。
 * 观察者或目标本身在展台内也算被挡（目标点在板上，正常数据不会发生）。
 */
export function isOccludedBy(observer: Vec, target: Vec, booth: Booth): boolean {
  if (pointInBooth(booth, observer) || pointInBooth(booth, target)) return true;
  for (const [e1, e2] of boothEdges(booth)) {
    if (segmentsIntersect(observer, target, e1, e2)) return true;
  }
  return false;
}

export function isOccluded(observer: Vec, target: Vec, booths: Booth[]): boolean {
  return booths.some((b) => isOccludedBy(observer, target, b));
}

/**
 * 求直线 observer -> board(t) 经过展台某条边两端点时的板上参数 t。
 *
 * 几何：边端点 q 与观察者 o 确定的射线，与展板所在直线的交点参数。
 * 对每个展台顶点求一次即可覆盖全部遮挡临界（边与边的交点即顶点）。
 * 返回 (0,1) 内的临界参数。
 */
function criticalParams(observer: Vec, board: Board, booth: Booth): number[] {
  const out: number[] = [];
  const boardDir = sub(board.b, board.a);
  for (const [e1, e2] of boothEdges(booth)) {
    for (const q of [e1, e2]) {
      const ray = sub(q, observer);
      const denom = cross(ray, boardDir);
      if (Math.abs(denom) < EPS) continue; // 平行，不产生翻转
      // observer + s*ray = board.a + t*boardDir
      const t = cross(sub(board.a, observer), ray) / denom;
      if (t > EPS && t < 1 - EPS) out.push(t);
    }
  }
  return out;
}

function mergeIntervals(intervals: Interval[]): Interval[] {
  if (intervals.length === 0) return [];
  const sorted = [...intervals].sort((a, b) => a.lo - b.lo);
  const merged: Interval[] = [sorted[0]];
  for (const iv of sorted.slice(1)) {
    const last = merged[merged.length - 1];
    if (iv.lo <= last.hi + EPS) {
      last.hi = Math.max(last.hi, iv.hi);
    } else {
      merged.push({ ...iv });
    }
  }
  return merged;
}

/**
 * 从 observer 看展板，未被任何展台挡住的板段子区间（t ∈ [0,1]）。
 * 完全被挡返回空数组；完全可见返回 [{0,1}]。
 */
export function visibleBoardIntervals(
  observer: Vec,
  board: Board,
  booths: Booth[],
): Interval[] {
  const cuts = new Set<number>([0, 1]);
  for (const booth of booths) {
    for (const t of criticalParams(observer, board, booth)) cuts.add(t);
  }
  const sorted = [...cuts].sort((a, b) => a - b);

  const visible: Interval[] = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const lo = sorted[i];
    const hi = sorted[i + 1];
    if (hi - lo < EPS) continue;
    const mid = boardPointAt(board, (lo + hi) / 2);
    if (!isOccluded(observer, mid, booths)) {
      visible.push({ lo, hi });
    }
  }
  return mergeIntervals(visible);
}

/** 某块板的可见部分总长度（cm），无遮挡时即板长 */
export function visibleBoardLength(
  observer: Vec,
  board: Board,
  booths: Booth[],
): number {
  const len = dist(board.a, board.b);
  return visibleBoardIntervals(observer, board, booths)
    .reduce((acc, iv) => acc + (iv.hi - iv.lo) * len, 0);
}

/**
 * 正面判定：观察者位于展板法线指向的半平面（板线上不算正面）。
 * 背面看时本函数为 false，后续可读判定直接失败。
 */
export function isOnFrontSide(observer: Vec, board: Board): boolean {
  return dot(sub(observer, board.a), board.normal) > EPS;
}

/**
 * 斜视角 θ（弧度）：板上点指向观察者的方向（gaze）与板法线的夹角。
 * 正面半平面内 θ ∈ [0, π/2)；背面会大于 π/2，由 isOnFrontSide 先行否决。
 */
export function obliqueAngle(observer: Vec, target: Vec, board: Board): number {
  const gaze = normalize(sub(observer, target));
  const c = clamp01(dot(gaze, board.normal));
  return Math.acos(c);
}

function clamp01(x: number): number {
  return Math.min(1, Math.max(-1, x));
}
