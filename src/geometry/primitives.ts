/** 基础几何类型与向量运算，全部使用纸样局部坐标。 */

export interface Pt {
  x: number;
  y: number;
}

export interface Seg {
  a: Pt;
  b: Pt;
}

export const EPS = 1e-9;

export const pt = (x: number, y: number): Pt => ({ x, y });

export const eq = (p: Pt, q: Pt, eps = EPS): boolean =>
  Math.abs(p.x - q.x) <= eps && Math.abs(p.y - q.y) <= eps;

export const add = (p: Pt, q: Pt): Pt => ({ x: p.x + q.x, y: p.y + q.y });
export const sub = (p: Pt, q: Pt): Pt => ({ x: p.x - q.x, y: p.y - q.y });
export const scale = (p: Pt, k: number): Pt => ({ x: p.x * k, y: p.y * k });

export const dot = (p: Pt, q: Pt): number => p.x * q.x + p.y * q.y;
export const cross = (p: Pt, q: Pt): number => p.x * q.y - p.y * q.x;

export const len = (p: Pt): number => Math.hypot(p.x, p.y);

export const dist = (p: Pt, q: Pt): number => len(sub(p, q));

export const mid = (p: Pt, q: Pt): Pt => ({
  x: (p.x + q.x) / 2,
  y: (p.y + q.y) / 2,
});

export const centroid = (poly: Pt[]): Pt => {
  const s = poly.reduce((acc, p) => add(acc, p), pt(0, 0));
  return scale(s, 1 / poly.length);
};

/** 逆时针夹角，范围 [0, 2π)。 */
export const angleOf = (v: Pt): number => {
  const a = Math.atan2(v.y, v.x);
  return a < 0 ? a + 2 * Math.PI : a;
};

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export const rectCorners = (r: Rect): Pt[] => [
  pt(r.x0, r.y0),
  pt(r.x1, r.y0),
  pt(r.x1, r.y1),
  pt(r.x0, r.y1),
];

export const rectEdges = (r: Rect): Seg[] => {
  const c = rectCorners(r);
  return c.map((p, i) => ({ a: p, b: c[(i + 1) % 4] }));
};

export const pointInRect = (p: Pt, r: Rect, eps = EPS): boolean =>
  p.x >= r.x0 - eps && p.x <= r.x1 + eps && p.y >= r.y0 - eps && p.y <= r.y1 + eps;

export type Orientation = -1 | 0 | 1;

export function orientation(a: Pt, b: Pt, c: Pt): Orientation {
  const v = cross(sub(b, a), sub(c, a));
  if (Math.abs(v) < EPS) return 0;
  return v > 0 ? 1 : -1;
}

/** 点是否落在线段上（含端点）。 */
export function pointOnSegment(p: Pt, s: Seg, eps = EPS): boolean {
  if (orientation(s.a, s.b, p) !== 0) return false;
  return (
    Math.min(s.a.x, s.b.x) - eps <= p.x &&
    p.x <= Math.max(s.a.x, s.b.x) + eps &&
    Math.min(s.a.y, s.b.y) - eps <= p.y &&
    p.y <= Math.max(s.a.y, s.b.y) + eps
  );
}

/** 线段与矩形（闭区域）是否相交，含贴着边界的情况。 */
export function segIntersectsRect(s: Seg, r: Rect, eps = EPS): boolean {
  if (pointInRect(s.a, r, eps) || pointInRect(s.b, r, eps)) return true;
  return rectEdges(r).some((e) => segIntersection(s, e, eps) !== null);
}

export interface SegHit {
  /** 交点位置。 */
  p: Pt;
  /** 在 s1 上的参数 t，p = a + t(b-a)。 */
  t1: number;
  /** 在 s2 上的参数 t。 */
  t2: number;
  /** true 表示交点在某条线段内部（两条都不是端点相接）。 */
  proper: boolean;
}

/**
 * 线段求交。重合视为不合法，由上层 validateCuts 拦截；
 * 端点相接、T 形相接都会返回，proper 为 false。
 */
export function segIntersection(s1: Seg, s2: Seg, eps = EPS): SegHit | null {
  const r = sub(s1.b, s1.a);
  const s = sub(s2.b, s2.a);
  const denom = cross(r, s);
  const qp = sub(s2.a, s1.a);

  if (Math.abs(denom) < eps) {
    // 平行：只处理共线重叠，返回重叠不算普通交点（上层按错误处理）。
    if (Math.abs(cross(qp, r)) < eps) {
      return null; // 共线情况交给 validateCuts 判重叠
    }
    return null;
  }

  const t1 = cross(qp, s) / denom;
  const t2 = cross(qp, r) / denom;
  if (t1 < -eps || t1 > 1 + eps || t2 < -eps || t2 > 1 + eps) return null;

  const tc1 = Math.min(1, Math.max(0, t1));
  const tc2 = Math.min(1, Math.max(0, t2));
  const p = add(s1.a, scale(r, tc1));
  const proper = tc1 > eps && tc1 < 1 - eps && tc2 > eps && tc2 < 1 - eps;
  return { p, t1: tc1, t2: tc2, proper };
}

/** 两条共线线段是否有正长度重叠。 */
export function collinearOverlap(s1: Seg, s2: Seg, eps = EPS): boolean {
  const r = sub(s1.b, s1.a);
  const s = sub(s2.b, s2.a);
  if (Math.abs(cross(r, s)) >= eps) return false;
  if (Math.abs(cross(sub(s2.a, s1.a), r)) >= eps) return false;

  const lengthSq = dot(r, r);
  if (lengthSq <= eps * eps) return false;
  // 把 s2 两端投影到 s1 的参数轴 t 上。
  const t = (p: Pt): number => dot(sub(p, s1.a), r) / lengthSq;
  const lo = Math.min(t(s2.a), t(s2.b));
  const hi = Math.max(t(s2.a), t(s2.b));
  return Math.min(1, hi) - Math.max(0, lo) > eps;
}

/** 射线法点在多边形内，边界点返回 true。 */
export function pointInPolygon(p: Pt, poly: Pt[], eps = EPS): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j];
    const b = poly[i];
    if (pointOnSegment(p, { a, b }, eps)) return true;
    const intersects =
      a.y > p.y !== b.y > p.y &&
      p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x;
    if (intersects) inside = !inside;
  }
  return inside;
}

/** 有向面积：正值为逆时针。 */
export function signedArea(poly: Pt[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    a += cross(p, q);
  }
  return a / 2;
}
