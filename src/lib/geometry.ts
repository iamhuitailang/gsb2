// 基础几何：向量、扇区判定、折线参数化
// 角度约定：世界坐标 x 向右、y 向上；0° 指向 +x，逆时针为正，角度统一按度处理。

export interface Vec2 {
  x: number;
  y: number;
}

/** 一只话筒的扇区参数。heading 与 halfAngle 均为度，heading 允许任意值（如 350）。 */
export interface Mic {
  id: string;
  name: string;
  color: string;
  pos: Vec2;
  /** 扇区中心方向（度），可为任意实数，内部用 atan2 归一化，天然支持跨 0°。 */
  heading: number;
  /** 半开角（度），全张角 = 2 * halfAngle。 */
  halfAngle: number;
  /** 最远拾音距离（米）。 */
  range: number;
}

export interface Polyline {
  points: Vec2[];
}

export interface Interval {
  a: number;
  b: number;
}

export const DEG = Math.PI / 180;

export const v = (x: number, y: number): Vec2 => ({ x, y });
export const add = (p: Vec2, q: Vec2): Vec2 => ({ x: p.x + q.x, y: p.y + q.y });
export const sub = (p: Vec2, q: Vec2): Vec2 => ({ x: p.x - q.x, y: p.y - q.y });
export const scale = (p: Vec2, k: number): Vec2 => ({ x: p.x * k, y: p.y * k });
export const dot = (p: Vec2, q: Vec2): number => p.x * q.x + p.y * q.y;
export const len = (p: Vec2): number => Math.hypot(p.x, p.y);
export const dist = (p: Vec2, q: Vec2): number => Math.hypot(p.x - q.x, p.y - q.y);

/** 归一化到 (-180, 180]，跨 0° 的方向差由此正确处理。 */
export function angleDiff(a: number, b: number): number {
  let d = (a - b) % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

/** 点 p 是否落在话筒扇区内（含边界）。 */
export function pointInSector(p: Vec2, m: Mic): boolean {
  const d = sub(p, m.pos);
  const r = len(d);
  if (r > m.range + 1e-9) return false;
  if (r < 1e-12) return true; // 与话筒重合，角度无定义，视为覆盖
  const bearing = Math.atan2(d.y, d.x) / DEG;
  return Math.abs(angleDiff(bearing, m.heading)) <= m.halfAngle + 1e-9;
}

/** 折线各段长度。 */
export function edgeLengths(path: Polyline): number[] {
  return path.points.slice(0, -1).map((p, i) => dist(p, path.points[i + 1]));
}

/** 折线总弧长（米）。 */
export function totalLength(path: Polyline): number {
  return edgeLengths(path).reduce((s, l) => s + l, 0);
}

/** 弧长 s（米） -> 折线上的点。 */
export function pointAt(path: Polyline, s: number): Vec2 {
  const pts = path.points;
  let rest = s;
  for (let i = 0; i < pts.length - 1; i++) {
    const seg = sub(pts[i + 1], pts[i]);
    const l = len(seg);
    if (rest <= l + 1e-12) {
      const t = l < 1e-12 ? 0 : rest / l;
      return add(pts[i], scale(seg, t));
    }
    rest -= l;
  }
  return { ...pts[pts.length - 1] };
}

/**
 * 求折线在弧长 s 处的切线方向（度）。拐点处返回下一段方向。
 */
export function tangentAt(path: Polyline, s: number): number {
  const pts = path.points;
  let rest = s;
  for (let i = 0; i < pts.length - 1; i++) {
    const seg = sub(pts[i + 1], pts[i]);
    const l = len(seg);
    if (rest <= l + 1e-12) return Math.atan2(seg.y, seg.x) / DEG;
    rest -= l;
  }
  const last = sub(pts[pts.length - 1], pts[pts.length - 2]);
  return Math.atan2(last.y, last.x) / DEG;
}

/** 折线上每一段的全局弧长起点 [0, l1, l1+l2, ...]。 */
export function edgeStarts(path: Polyline): number[] {
  const starts: number[] = [0];
  const lens = edgeLengths(path);
  for (const l of lens) starts.push(starts[starts.length - 1] + l);
  return starts;
}

export function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}
