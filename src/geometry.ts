/**
 * 基础几何类型与向量运算（俯视图，世界单位：厘米）。
 * 所有计算均为纯函数，不依赖 DOM / Canvas，便于单测复查。
 */

export interface Vec {
  x: number;
  y: number;
}

/** 展板：一条有朝向的线段，front 一侧为 normal 指向的半平面 */
export interface Board {
  id: string;
  label: string;
  /** 线段端点 1（t=0） */
  a: Vec;
  /** 线段端点 2（t=1） */
  b: Vec;
  /** 单位法线，指向展板正面 */
  normal: Vec;
  /** 字高 h（cm），不需要识别真实字体 */
  letterHeight: number;
}

/** 展台：带宽度的不透明矩形（俯视） */
export interface Booth {
  id: string;
  label: string;
  center: Vec;
  /** 宽度方向半长（local x） */
  halfWidth: number;
  /** 进深方向半长（local y） */
  halfDepth: number;
  /** local x 轴在世界坐标中的朝向（弧度） */
  angle: number;
}

/** 走线拐点 */
export interface RouteNode {
  id: string;
  pos: Vec;
}

/**
 * 可读规则约定（试验页说明中同步展示）。
 *  - 仅正面可读：观察者必须位于法线指向的半平面
 *  - 斜视角 θ ≤ maxObliqueAngleDeg（视线与法线的夹角）
 *  - 斜看后有效字宽 = h·cosθ，对应最大可读距离 D = distanceFactor·h·cosθ
 *  - 视线穿过任意展台矩形即被遮挡；只挡住一部分时只隐藏对应板段
 */
export const LEGIBILITY_RULES = {
  /** 最大可读距离 = 该系数 × 字高 × cosθ */
  distanceFactor: 200,
  /** 最大允许斜视角（度） */
  maxObliqueAngleDeg: 60,
  /** 走线重采样步长（cm） */
  sampleStepCm: 25,
  /** 可读边界二分细化容差（cm） */
  refineToleranceCm: 5,
} as const;

export const EPS = 1e-9;

export const v = (x: number, y: number): Vec => ({ x, y });
export const add = (p: Vec, q: Vec): Vec => ({ x: p.x + q.x, y: p.y + q.y });
export const sub = (p: Vec, q: Vec): Vec => ({ x: p.x - q.x, y: p.y - q.y });
export const scale = (p: Vec, s: number): Vec => ({ x: p.x * s, y: p.y * s });
export const dot = (p: Vec, q: Vec): number => p.x * q.x + p.y * q.y;
export const cross = (p: Vec, q: Vec): number => p.x * q.y - p.y * q.x;
export const length = (p: Vec): number => Math.hypot(p.x, p.y);
export const dist = (p: Vec, q: Vec): number => length(sub(p, q));

export function normalize(p: Vec): Vec {
  const l = length(p);
  if (l < EPS) throw new Error('cannot normalize zero vector');
  return { x: p.x / l, y: p.y / l };
}

export const lerp = (p: Vec, q: Vec, t: number): Vec => ({
  x: p.x + (q.x - p.x) * t,
  y: p.y + (q.y - p.y) * t,
});

export const clamp = (x: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, x));

/** 展板方向（a -> b 的单位向量） */
export function boardDirection(board: Board): Vec {
  return normalize(sub(board.b, board.a));
}

/** 展板上参数 t ∈ [0,1] 对应的点 */
export function boardPointAt(board: Board, t: number): Vec {
  return lerp(board.a, board.b, t);
}

export function boardLength(board: Board): number {
  return dist(board.a, board.b);
}

/** 展台 local 坐标轴（u = 宽度方向，v = 进深方向） */
export function boothAxes(booth: Booth): { u: Vec; v: Vec } {
  return {
    u: { x: Math.cos(booth.angle), y: Math.sin(booth.angle) },
    v: { x: -Math.sin(booth.angle), y: Math.cos(booth.angle) },
  };
}

/** 展台四角（世界坐标，按逆时针顺序） */
export function boothCorners(booth: Booth): [Vec, Vec, Vec, Vec] {
  const { u, v } = boothAxes(booth);
  const hu = scale(u, booth.halfWidth);
  const hv = scale(v, booth.halfDepth);
  return [
    add(add(booth.center, scale(hu, -1)), scale(hv, -1)),
    add(booth.center, add(hu, scale(hv, -1))),
    add(booth.center, add(hu, hv)),
    add(add(booth.center, scale(hu, -1)), hv),
  ];
}

/** 展台四条边（世界坐标线段） */
export function boothEdges(booth: Booth): [Vec, Vec][] {
  const [c0, c1, c2, c3] = boothCorners(booth);
  return [
    [c0, c1],
    [c1, c2],
    [c2, c3],
    [c3, c0],
  ];
}

/** 世界坐标 -> 展台 local 坐标 */
export function toBoothLocal(booth: Booth, p: Vec): Vec {
  const d = sub(p, booth.center);
  const { u, v } = boothAxes(booth);
  return { x: dot(d, u), y: dot(d, v) };
}

/** 点是否在展台内（含边界） */
export function pointInBooth(booth: Booth, p: Vec): boolean {
  const l = toBoothLocal(booth, p);
  return (
    Math.abs(l.x) <= booth.halfWidth + EPS &&
    Math.abs(l.y) <= booth.halfDepth + EPS
  );
}
