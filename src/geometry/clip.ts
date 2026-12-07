// 裁剪矩形下的可见部分保留与“超边”标记。
// 所有输入输出均为同一局部坐标系内的点，不涉及屏幕坐标。

import type { Vec2 } from './transform.ts';
import { dist } from './transform.ts';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ClipRun {
  /** 落在裁剪框内的连续可见段 */
  visible: Vec2[];
}

export interface PolylineClipResult {
  runs: ClipRun[];
  /** 超边点：可见段在裁剪框边界上的端点（每条可见段最多两个） */
  overEdgePoints: Vec2[];
}

export function rectContains(r: Rect, p: Vec2): boolean {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
}

function inside(p: Vec2, r: Rect): boolean {
  // 边界算在内，避免贴边折线被切碎
  return rectContains(r, p);
}

/** Liang–Barsky 线段裁剪：返回框内部分，完全在外返回 null */
export function clipSegment(p0: Vec2, p1: Vec2, r: Rect): [Vec2, Vec2] | null {
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  let t0 = 0;
  let t1 = 1;
  const checks: [number, number][] = [
    [-dx, p0.x - r.x],
    [dx, r.x + r.w - p0.x],
    [-dy, p0.y - r.y],
    [dy, r.y + r.h - p0.y],
  ];
  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-15) {
      if (q < 0) return null;
    } else {
      const t = q / p;
      if (p < 0) {
        if (t > t1) return null;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return null;
        if (t < t1) t1 = t;
      }
    }
  }
  const lerp = (t: number): Vec2 => ({ x: p0.x + t * dx, y: p0.y + t * dy });
  return [lerp(t0), lerp(t1)];
}

/**
 * 折线按裁剪框切成若干可见段；每段落在框边上的端点记为超边点。
 * 框内的原有顶点完整保留，因此“实际能看见的部分”不丢形状。
 */
export function clipPolyline(points: Vec2[], r: Rect): PolylineClipResult {
  const runs: ClipRun[] = [];
  const overEdgePoints: Vec2[] = [];
  let current: Vec2[] = [];

  const flush = () => {
    if (current.length >= 2) {
      runs.push({ visible: current });
      const first = current[0];
      const last = current[current.length - 1];
      if (onBoundary(first, r)) overEdgePoints.push(first);
      if (onBoundary(last, r) && dist(first, last) > 1e-9) overEdgePoints.push(last);
    }
    current = [];
  };

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const seg = clipSegment(a, b, r);
    if (!seg) {
      flush();
      continue;
    }
    const [c, d] = seg;
    if (current.length === 0) {
      current.push(c);
    } else if (dist(current[current.length - 1], c) > 1e-9) {
      // 理论上相邻裁剪段首尾相接；不一致时另起一段
      flush();
      current.push(c);
    }
    if (dist(c, d) > 1e-12) current.push(d);
  }
  flush();
  return { runs, overEdgePoints };
}

export function onBoundary(p: Vec2, r: Rect): boolean {
  const eps = 1e-9 * Math.max(1, r.w, r.h);
  return (
    Math.abs(p.x - r.x) <= eps ||
    Math.abs(p.x - (r.x + r.w)) <= eps ||
    Math.abs(p.y - r.y) <= eps ||
    Math.abs(p.y - (r.y + r.h)) <= eps
  );
}

/** 凸多边形（矩形）Sutherland–Hodgman 裁剪，用于闭合形状 */
export function clipPolygon(points: Vec2[], r: Rect): Vec2[] {
  let out = points;
  const edges: ((p: Vec2) => boolean)[] = [
    (p) => p.x >= r.x,
    (p) => p.x <= r.x + r.w,
    (p) => p.y >= r.y,
    (p) => p.y <= r.y + r.h,
  ];
  const intersect: ((a: Vec2, b: Vec2) => Vec2)[] = [
    (a, b) => lerpAt(a, b, (r.x - a.x) / (b.x - a.x)),
    (a, b) => lerpAt(a, b, (r.x + r.w - a.x) / (b.x - a.x)),
    (a, b) => lerpAt(a, b, (r.y - a.y) / (b.y - a.y)),
    (a, b) => lerpAt(a, b, (r.y + r.h - a.y) / (b.y - a.y)),
  ];
  for (let e = 0; e < 4; e++) {
    const inp = out;
    out = [];
    if (inp.length === 0) break;
    for (let i = 0; i < inp.length; i++) {
      const cur = inp[i];
      const prev = inp[(i + inp.length - 1) % inp.length];
      const curIn = edges[e](cur);
      const prevIn = edges[e](prev);
      if (curIn) {
        if (!prevIn) out.push(intersect[e](prev, cur));
        out.push(cur);
      } else if (prevIn) {
        out.push(intersect[e](prev, cur));
      }
    }
  }
  return out;
}

function lerpAt(a: Vec2, b: Vec2, t: number): Vec2 {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/** 形状包围盒是否与裁剪框相交且自身有部分在外——用于给闭合形状标超边 */
export function bboxOverflows(
  min: Vec2,
  max: Vec2,
  r: Rect,
): { crosses: boolean; overEdgePoints: Vec2[] } {
  const crosses =
    min.x < r.x || min.y < r.y || max.x > r.x + r.w || max.y > r.y + r.h;
  const overEdgePoints: Vec2[] = [];
  if (!crosses) return { crosses, overEdgePoints };
  const corners: Vec2[] = [
    { x: min.x, y: min.y },
    { x: max.x, y: min.y },
    { x: max.x, y: max.y },
    { x: min.x, y: max.y },
  ];
  for (let i = 0; i < corners.length; i++) {
    const seg = clipSegment(corners[i], corners[(i + 1) % 4], r);
    if (seg) {
      for (const p of seg) if (onBoundary(p, r)) overEdgePoints.push(p);
    }
  }
  return { crosses, overEdgePoints };
}
