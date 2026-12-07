/**
 * 纯几何计算：视角变换、绳身折线、交叉检测、命中测试。
 * 这里不碰 DOM，全部可单测。
 */
import type { BoardData, Crossing, Pt, StringDef, ViewSide, ViewTransform } from './types.js';

/** 后台坐标 -> 某一视角的坐标。前台 = 纵轴镜像（x 取反），y 不变 */
export function toViewPoint(p: Pt, side: ViewSide): Pt {
  return side === 'back' ? { x: p.x, y: p.y } : { x: -p.x, y: p.y };
}

/** 世界坐标（某视角）-> 屏幕像素 */
export function worldToScreen(p: Pt, tr: ViewTransform): Pt {
  return { x: p.x * tr.scale + tr.tx, y: p.y * tr.scale + tr.ty };
}

/** 屏幕像素 -> 世界坐标（某视角） */
export function screenToWorld(p: Pt, tr: ViewTransform): Pt {
  return { x: (p.x - tr.tx) / tr.scale, y: (p.y - tr.ty) / tr.scale };
}

/** 把屏幕点先换算到后台坐标系：前台屏幕点需先镜像回后台，再参与同一份数据的命中测试 */
export function screenToBack(p: Pt, side: ViewSide, tr: ViewTransform): Pt {
  const w = screenToWorld(p, tr);
  return side === 'back' ? w : { x: -w.x, y: w.y };
}

/** 求一根绳在后台坐标系下的折线顶点（杆位 → [环…] → 挂点） */
export function stringPolyline(data: BoardData, s: StringDef): Pt[] {
  const slot = data.barSlots.find((b) => b.id === s.fromSlotId);
  const attach = data.attachments.find((a) => a.id === s.toAttachmentId);
  if (!slot || !attach) return [];
  const pts: Pt[] = [{ x: slot.x, y: slot.y }];
  for (const hop of s.route) {
    const ring = data.guideRings.find((r) => r.id === hop.ringId);
    if (ring) pts.push({ x: ring.x, y: ring.y });
  }
  pts.push({ x: attach.x, y: attach.y });
  return pts;
}

/** 线段相交（含交点），共线重叠不算交叉 */
function segmentIntersection(a: Pt, b: Pt, c: Pt, d: Pt): Pt | null {
  const r = { x: b.x - a.x, y: b.y - a.y };
  const s2 = { x: d.x - c.x, y: d.y - c.y };
  const denom = r.x * s2.y - r.y * s2.x;
  if (Math.abs(denom) < 1e-9) return null;
  const qpx = c.x - a.x;
  const qpy = c.y - a.y;
  const t = (qpx * s2.y - qpy * s2.x) / denom;
  const u = (qpx * r.y - qpy * r.x) / denom;
  const eps = 1e-9;
  if (t < eps || t > 1 - eps || u < eps || u > 1 - eps) return null;
  return { x: a.x + t * r.x, y: a.y + t * r.y };
}

/** 折线的所有线段（相邻顶点对） */
function polylineSegments(pts: Pt[]): [Pt, Pt][] {
  const out: [Pt, Pt][] = [];
  for (let i = 0; i + 1 < pts.length; i++) out.push([pts[i]!, pts[i + 1]!]);
  return out;
}

/**
 * 计算全部绳间交叉。
 * 注意：同一根绳经过转向环时，环两侧属于同一根绳，不产生交叉；
 * 共享端点（同一杆位/挂点，换线残影场景）也不算交叉。
 */
export function findCrossings(data: BoardData): Crossing[] {
  const lines = data.strings
    .filter((s) => s.active)
    .map((s) => ({ s, pts: stringPolyline(data, s) }))
    .filter((l) => l.pts.length >= 2);
  const out: Crossing[] = [];
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      const A = lines[i]!;
      const B = lines[j]!;
      const sharedEnd =
        A.s.fromSlotId === B.s.fromSlotId || A.s.toAttachmentId === B.s.toAttachmentId;
      if (sharedEnd) continue;
      for (const [a, b] of polylineSegments(A.pts)) {
        for (const [c, d] of polylineSegments(B.pts)) {
          const at = segmentIntersection(a, b, c, d);
          if (at) out.push({ stringA: A.s.id, stringB: B.s.id, at });
        }
      }
    }
  }
  return out;
}

/** 点到线段距离（世界单位） */
export function distanceToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-12) return Math.hypot(p.x - a.x, p.y - a.y);
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** 点到折线的最短距离 */
export function distanceToPolyline(p: Pt, pts: Pt[]): number {
  let best = Infinity;
  for (const [a, b] of polylineSegments(pts)) {
    best = Math.min(best, distanceToSegment(p, a, b));
  }
  return best;
}

export interface HitResult {
  kind: 'string' | 'slot' | 'attachment';
  id: string;
  /** 命中的绳号（仅 kind=string），由 id 反查得到，不由位置顺序推断 */
  stringNumber?: number;
  distance: number;
}

/**
 * 在后台坐标下做命中测试，返回阈值内最近的元素。
 * 关键：始终通过数据中的稳定 id 关联，再取 string.number；
 * 杆被拖动、视图缩放/镜像都不会让相邻绳的编号互相串用。
 * 同距离时杆位/挂点优先于绳身（端点处不会被绳「盖住」节点）。
 */
export function hitTest(
  data: BoardData,
  backPoint: Pt,
  toleranceWorld = 2.5,
): HitResult | null {
  const candidates: HitResult[] = [];
  const collect = (r: HitResult) => {
    if (r.distance <= toleranceWorld) candidates.push(r);
  };

  for (const s of data.strings) {
    if (!s.active) continue;
    const pts = stringPolyline(data, s);
    if (pts.length < 2) continue;
    collect({ kind: 'string', id: s.id, stringNumber: s.number, distance: distanceToPolyline(backPoint, pts) });
  }
  for (const slot of data.barSlots) {
    collect({ kind: 'slot', id: slot.id, distance: Math.hypot(backPoint.x - slot.x, backPoint.y - slot.y) });
  }
  for (const a of data.attachments) {
    collect({ kind: 'attachment', id: a.id, distance: Math.hypot(backPoint.x - a.x, backPoint.y - a.y) });
  }
  const priority = { slot: 0, attachment: 1, string: 2 } as const;
  candidates.sort((x, y) => x.distance - y.distance || priority[x.kind] - priority[y.kind]);
  return candidates[0] ?? null;
}

/** 折线中点（用于放绳号标签，避开交叉点） */
export function polylineMidpoint(pts: Pt[]): Pt {
  if (pts.length === 0) return { x: 0, y: 0 };
  if (pts.length === 1) return pts[0]!;
  const segs = polylineSegments(pts);
  let total = 0;
  const lens: number[] = [];
  for (const [a, b] of segs) {
    const l = Math.hypot(b.x - a.x, b.y - a.y);
    lens.push(l);
    total += l;
  }
  let remain = total / 2;
  for (let i = 0; i < segs.length; i++) {
    const [a, b] = segs[i]!;
    const l = lens[i]!;
    if (remain <= l) {
      const t = l === 0 ? 0 : remain / l;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    remain -= l;
  }
  return pts[pts.length - 1]!;
}

/** 两条折线是否几何相交（供小样/导出复用） */
export function polylinesIntersect(ptsA: Pt[], ptsB: Pt[]): boolean {
  for (const [a, b] of polylineSegments(ptsA)) {
    for (const [c, d] of polylineSegments(ptsB)) {
      if (segmentIntersection(a, b, c, d)) return true;
    }
  }
  return false;
}
