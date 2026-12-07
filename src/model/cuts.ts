/** 裁线合法性校验：必须在纸内、非退化、组内组间都不得自交（端点相接与 T/Y 形允许）。 */
import { EPS, Pt, Seg, collinearOverlap, dist, pointInRect, segIntersection } from '../geometry/primitives';

export interface CutValidation {
  ok: boolean;
  errors: string[];
}

export function validateCuts(
  paper: { width: number; height: number },
  existing: Seg[],
  incoming: Seg[],
): CutValidation {
  const errors: string[] = [];
  const bounds = { x0: 0, y0: 0, x1: paper.width, y1: paper.height };

  incoming.forEach((s, i) => {
    if (dist(s.a, s.b) <= EPS) {
      errors.push(`第 ${i + 1} 条裁线长度为零`);
    }
    if (!pointInRect(s.a, bounds) || !pointInRect(s.b, bounds)) {
      errors.push(`第 ${i + 1} 条裁线端点超出纸样`);
    }
  });

  const checkPair = (s1: Seg, s2: Seg, label1: string, label2: string) => {
    const hit = segIntersection(s1, s2);
    if (hit?.proper) {
      errors.push(`${label1} 与 ${label2} 在内部交叉（只允许端点相接或 T/Y 形汇合）`);
    }
    if (collinearOverlap(s1, s2)) {
      errors.push(`${label1} 与 ${label2} 共线重叠`);
    }
  };

  for (let i = 0; i < incoming.length; i++) {
    for (let j = i + 1; j < incoming.length; j++) {
      checkPair(incoming[i], incoming[j], `新裁线 ${i + 1}`, `新裁线 ${j + 1}`);
    }
  }
  existing.forEach((s, i) => {
    incoming.forEach((t, j) => checkPair(s, t, `已有裁线 ${i + 1}`, `新裁线 ${j + 1}`));
  });

  return { ok: errors.length === 0, errors };
}

/** 把一条在片内桌面坐标下绘制的裁线，映回原纸坐标。 */
export function mapDesktopCutToPaper(
  s: Seg,
  centroid: Pt,
  tr: { dx: number; dy: number; flipH: boolean; flipV: boolean },
): Seg {
  const inv = (p: Pt): Pt => {
    // 正向：paper -> desktop
    // dx' = sx*(x-cx)+cx+dx；逆向先平移再反号。
    let x = p.x - centroid.x - tr.dx;
    let y = p.y - centroid.y - tr.dy;
    if (tr.flipH) x = -x;
    if (tr.flipV) y = -y;
    return { x: x + centroid.x, y: y + centroid.y };
  };
  return { a: inv(s.a), b: inv(s.b) };
}

/** Sutherland–Hodgman 裁剪：把开放线段限制在凸多边形（碎片）内，返回落在片内的部分。 */
export function clipSegmentToPolygon(s: Seg, poly: Pt[]): Seg | null {
  // 凸多边形按逆时针，内部在每条有向边左侧（边半平面）。
  const insideEdge = (p: Pt, a: Pt, b: Pt): boolean =>
    (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) >= -EPS;

  const intersect = (p: Pt, q: Pt, a: Pt, b: Pt): Pt => {
    const d1 = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    const d2 = (b.x - a.x) * (q.y - a.y) - (b.y - a.y) * (q.x - a.x);
    const t = d1 / (d1 - d2);
    return { x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y) };
  };

  // 开放线段逐边裁剪：首点按边半平面决定去留，只处理相邻点对（不做首尾回绕）。
  let out: Pt[] = [s.a, s.b];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if (out.length < 2) return null;
    const input = out;
    out = insideEdge(input[0], a, b) ? [input[0]] : [];
    for (let k = 0; k + 1 < input.length; k++) {
      const p = input[k];
      const q = input[k + 1];
      const pin = insideEdge(p, a, b);
      const qin = insideEdge(q, a, b);
      if (pin && qin) {
        out.push(q);
      } else if (pin && !qin) {
        out.push(intersect(p, q, a, b));
      } else if (!pin && qin) {
        out.push(intersect(p, q, a, b));
        out.push(q);
      }
    }
  }
  if (out.length < 2) return null;
  // 取相距最远的两点作为裁剪后的线段。
  let best: Seg = { a: out[0], b: out[1] };
  let bestD = 0;
  for (let i = 0; i < out.length; i++) {
    for (let j = i + 1; j < out.length; j++) {
      const d = dist(out[i], out[j]);
      if (d > bestD) {
        bestD = d;
        best = { a: out[i], b: out[j] };
      }
    }
  }
  return bestD > EPS ? best : null;
}
