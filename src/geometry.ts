import type { Vec2 } from './types';

export function pointsEqual(a: Vec2, b: Vec2, eps = 1e-9): boolean {
  return Math.abs(a.x - b.x) <= eps && Math.abs(a.y - b.y) <= eps;
}

export function polygonBounds(poly: Vec2[]): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of poly) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  return { minX, minY, maxX, maxY };
}

/** 射线法判断点是否在多边形内（边上也算在内）。 */
export function pointInPolygon(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    const intersects =
      a.y > p.y !== b.y > p.y &&
      p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x;
    if (intersects) inside = !inside;
    // 点在边上
    if (pointOnSegment(p, a, b)) return true;
  }
  return inside;
}

function pointOnSegment(p: Vec2, a: Vec2, b: Vec2): boolean {
  const cross = (p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x);
  if (Math.abs(cross) > 1e-9) return false;
  const dot = (p.x - a.x) * (p.x - b.x) + (p.y - a.y) * (p.y - b.y);
  return dot <= 1e-9;
}

export function polygonArea(poly: Vec2[]): number {
  return Math.abs(signedArea(poly));
}

function signedArea(poly: Vec2[]): number {
  if (poly.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

/** 返回逆时针绕序的副本（已是逆时针则原样返回）。 */
export function ensureCCW(poly: Vec2[]): Vec2[] {
  return signedArea(poly) >= 0 ? poly : [...poly].reverse();
}

/** Sutherland–Hodgman：用凸裁剪矩形 (minX,minY)-(maxX,maxY) 裁多边形。 */
export function clipPolygonToRect(
  poly: Vec2[],
  rect: { minX: number; minY: number; maxX: number; maxY: number },
): Vec2[] {
  if (poly.length === 0) return [];
  const edges: Array<{ inside: (p: Vec2) => boolean; intersect: (a: Vec2, b: Vec2) => Vec2 }> = [
    {
      inside: (p) => p.x >= rect.minX,
      intersect: (a, b) => ({ x: rect.minX, y: a.y + ((rect.minX - a.x) * (b.y - a.y)) / (b.x - a.x) }),
    },
    {
      inside: (p) => p.x <= rect.maxX,
      intersect: (a, b) => ({ x: rect.maxX, y: a.y + ((rect.maxX - a.x) * (b.y - a.y)) / (b.x - a.x) }),
    },
    {
      inside: (p) => p.y >= rect.minY,
      intersect: (a, b) => ({ x: a.x + ((rect.minY - a.y) * (b.x - b.x)) / (b.y - a.y), y: rect.minY }),
    },
    {
      inside: (p) => p.y <= rect.maxY,
      intersect: (a, b) => ({ x: a.x + ((rect.maxY - a.y) * (b.x - b.x)) / (b.y - a.y), y: rect.maxY }),
    },
  ];

  let out = poly;
  for (const edge of edges) {
    if (out.length === 0) return [];
    const input = out;
    out = [];
    for (let i = 0; i < input.length; i++) {
      const cur = input[i];
      const prev = input[(i + input.length - 1) % input.length];
      const curIn = edge.inside(cur);
      const prevIn = edge.inside(prev);
      if (curIn) {
        if (!prevIn) out.push(edge.intersect(prev, cur));
        out.push(cur);
      } else if (prevIn) {
        out.push(edge.intersect(prev, cur));
      }
    }
  }
  // 去掉连续重复点
  const deduped: Vec2[] = [];
  for (const p of out) {
    if (deduped.length === 0 || !pointsEqual(p, deduped[deduped.length - 1])) deduped.push(p);
  }
  if (deduped.length > 1 && pointsEqual(deduped[0], deduped[deduped.length - 1])) deduped.pop();
  return deduped;
}

/**
 * 两简单多边形相交面积（栅格采样估算）。
 * 人形片是凹多边形，解析裁剪（Sutherland–Hodgman）对凹裁剪体会失效；
 * 遮挡面积只用于排练核对的相对比较，这里在外接矩形内按固定步长采样，
 * 同时落在两个多边形内的样本数 × 单元格面积即相交面积。
 */
export function polygonIntersectionArea(a: Vec2[], b: Vec2[]): number {
  if (a.length < 3 || b.length < 3) return 0;
  const ba = polygonBounds(a);
  const bb = polygonBounds(b);
  const minX = Math.max(ba.minX, bb.minX);
  const maxX = Math.min(ba.maxX, bb.maxX);
  const minY = Math.max(ba.minY, bb.minY);
  const maxY = Math.min(ba.maxY, bb.maxY);
  if (minX >= maxX || minY >= maxY) return 0;

  const span = Math.max(ba.maxX - ba.minX, ba.maxY - ba.minY, bb.maxX - bb.minX, bb.maxY - bb.minY);
  const step = Math.max(0.5, span / 200); // 每个方向约 200 格
  let hits = 0;
  let count = 0;
  for (let x = minX + step / 2; x < maxX; x += step) {
    for (let y = minY + step / 2; y < maxY; y += step) {
      count++;
      const p = { x, y };
      if (pointInPolygon(p, a) && pointInPolygon(p, b)) hits++;
    }
  }
  if (count === 0) return 0;
  return hits * step * step;
}

/** 两凸多边形相交面积（保留旧名，内部走通用实现）。 */
export function convexIntersectionArea(a: Vec2[], b: Vec2[]): number {
  return polygonIntersectionArea(a, b);
}
