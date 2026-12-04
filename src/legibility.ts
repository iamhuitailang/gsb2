/**
 * 单观察点对单块展板的可读判定。
 *
 * 规则（数值见 LEGIBILITY_RULES，试验页同步说明）：
 *  1. 背面不可读：观察者必须在法线指向的半平面；
 *  2. 斜视角 θ = angle(gaze, normal) ≤ maxObliqueAngleDeg；
 *  3. 斜看后有效字宽 = h·cosθ，最大可读距离 D = distanceFactor·h·cosθ，
 *     即实际距离 d 必须满足 d ≤ D；
 *  4. 展台遮挡只作用于板段子区间，可读结果按可见子区间逐段给出。
 *
 * 解析推导（板为直线段，设观察者到板线的垂直距离为 c，沿板方向相对
 * 投影点的偏移为 s，则 d² = c² + s²，且 cosθ = c/d）：
 *  - 角度约束 θ ≤ α：c/d ≥ cosα ⇒ |s| ≤ c·tanα；
 *  - 距离约束 d ≤ K·h·cosθ = K·h·c/d（K = distanceFactor）
 *    ⇒ d² ≤ K·h·c ⇒ |s| ≤ √(K·h·c − c²)（需 c ≤ K·h）。
 *    注意 cosθ 代入后被消去：斜看的距离收紧已由 d 本身承担。
 * 两个约束都只限制 |s|，故板上可行 t 是关于投影点 t0 的单个连续区间，
 * 再与未被遮挡的可见子区间求交即可，无需密集采样或二分。
 */

import {
  Board,
  Booth,
  EPS,
  LEGIBILITY_RULES,
  Vec,
  boardLength,
  boardPointAt,
  clamp,
  dist,
} from './geometry';
import {
  Interval,
  isOnFrontSide,
  obliqueAngle,
  visibleBoardIntervals,
} from './visibility';

/** 一个可读板段子区间（t ∈ [0,1]）及其最差点指标 */
export interface ReadableSegment extends Interval {
  /** 段内实际长度（cm） */
  lengthCm: number;
  /** 段两端点中更大的斜视角（度） */
  worstAngleDeg: number;
  /** 段两端点中更大的距离（cm） */
  worstDistanceCm: number;
  /** 该最差角度下允许的最大距离 D = distanceFactor·h·cosθ（cm） */
  maxAllowedDistanceCm: number;
}

export interface BoardLegibilityResult {
  boardId: string;
  /** 是否在正面半平面（背面时直接 false，不产生任何可读段） */
  frontSide: boolean;
  /** 至少存在一个可读子区间 */
  readable: boolean;
  readableSegments: ReadableSegment[];
  /** 可读部分合计长度（cm） */
  readableLengthCm: number;
  /** 未被展台挡住的板段（不论距离/角度是否达标） */
  visibleSegments: Interval[];
  /** 板上离观察者最近点的参数 t（用于指标展示） */
  nearestT: number;
  nearestDistanceCm: number;
  nearestAngleDeg: number;
}

const maxAngleRad =
  (LEGIBILITY_RULES.maxObliqueAngleDeg * Math.PI) / 180;

/** 板上 t 点的单点指标（不判遮挡） */
export function pointMetrics(observer: Vec, board: Board, t: number) {
  const target = boardPointAt(board, clamp(t, 0, 1));
  const d = dist(observer, target);
  const theta = obliqueAngle(observer, target, board);
  const maxAllowed =
    LEGIBILITY_RULES.distanceFactor * board.letterHeight * Math.cos(theta);
  return {
    target,
    distanceCm: d,
    angleRad: theta,
    angleDeg: (theta * 180) / Math.PI,
    maxAllowedDistanceCm: maxAllowed,
    angleOk: theta <= maxAngleRad,
    distanceOk: d <= maxAllowed + EPS,
  };
}

function intersectIv(a: Interval, b: Interval): Interval | null {
  const lo = Math.max(a.lo, b.lo);
  const hi = Math.min(a.hi, b.hi);
  return hi - lo >= EPS ? { lo, hi } : null;
}

/**
 * 不考虑遮挡时，板上满足角度+距离约束的 t 区间（解析解）。
 * 背面或垂直距离已超 K·h 时返回 null。
 */
export function feasibleInterval(
  observer: Vec,
  board: Board,
): Interval | null {
  const dx = board.b.x - board.a.x;
  const dy = board.b.y - board.a.y;
  const len2 = dx * dx + dy * dy;
  const L = Math.sqrt(len2);
  const t0 =
    ((observer.x - board.a.x) * dx + (observer.y - board.a.y) * dy) / len2;
  // 垂直距离：法线方向的有符号距离
  const c =
    (observer.x - board.a.x) * board.normal.x +
    (observer.y - board.a.y) * board.normal.y;
  if (c <= EPS) return null; // 背面或贴线

  const K = LEGIBILITY_RULES.distanceFactor;
  // 角度约束允许的沿板偏移（cm）
  const sAngle = c * Math.tan(maxAngleRad);
  // 距离约束允许的沿板偏移（cm）
  const distSquared = K * board.letterHeight * c - c * c;
  if (distSquared < 0) return null; // c > K·h，正前方也读不到
  const sMax = Math.min(sAngle, Math.sqrt(Math.max(0, distSquared)));
  if (sMax <= EPS) return null; // 角度/距离约束已退化，无任何可读点
  const halfT = sMax / L;
  const lo = clamp(t0 - halfT, 0, 1);
  const hi = clamp(t0 + halfT, 0, 1);
  return hi - lo > EPS ? { lo, hi } : null;
}

/** 评估观察点对一块板的可读性（含遮挡切分） */
export function evaluateBoard(
  observer: Vec,
  board: Board,
  booths: Booth[],
): BoardLegibilityResult {
  const frontSide = isOnFrontSide(observer, board);
  const visibleSegments = frontSide
    ? visibleBoardIntervals(observer, board, booths)
    : [];
  const feasible = frontSide ? feasibleInterval(observer, board) : null;

  const readableSegments: ReadableSegment[] = [];
  if (feasible) {
    for (const iv of visibleSegments) {
      const overlap = intersectIv(iv, feasible);
      if (!overlap) continue;
      const mLo = pointMetrics(observer, board, overlap.lo);
      const mHi = pointMetrics(observer, board, overlap.hi);
      const worstAngleRad = Math.max(mLo.angleRad, mHi.angleRad);
      readableSegments.push({
        lo: overlap.lo,
        hi: overlap.hi,
        lengthCm: (overlap.hi - overlap.lo) * boardLength(board),
        worstAngleDeg: Math.max(mLo.angleDeg, mHi.angleDeg),
        worstDistanceCm: Math.max(mLo.distanceCm, mHi.distanceCm),
        maxAllowedDistanceCm:
          LEGIBILITY_RULES.distanceFactor *
          board.letterHeight *
          Math.cos(worstAngleRad),
      });
    }
  }

  // 最近点：投影到板线后裁剪到 [0,1]
  const dx = board.b.x - board.a.x;
  const dy = board.b.y - board.a.y;
  const nearestT = clamp(
    ((observer.x - board.a.x) * dx + (observer.y - board.a.y) * dy) /
      (dx * dx + dy * dy),
    0,
    1,
  );
  const nearest = pointMetrics(observer, board, nearestT);

  return {
    boardId: board.id,
    frontSide,
    readable: readableSegments.length > 0,
    readableSegments,
    readableLengthCm: readableSegments.reduce(
      (acc, s) => acc + s.lengthCm,
      0,
    ),
    visibleSegments,
    nearestT,
    nearestDistanceCm: nearest.distanceCm,
    nearestAngleDeg: nearest.angleDeg,
  };
}

export interface LegibilitySnapshot {
  observer: Vec;
  results: BoardLegibilityResult[];
}

/** 评估观察点对所有板的可读性 */
export function evaluateAt(
  observer: Vec,
  boards: Board[],
  booths: Booth[],
): LegibilitySnapshot {
  return {
    observer,
    results: boards.map((b) => evaluateBoard(observer, b, booths)),
  };
}
