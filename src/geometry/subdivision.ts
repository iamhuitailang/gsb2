/**
 * 平面细分：把纸边与全部裁线求交、切成互不交叉的原子边，
 * 再用半边（DCEL）绕行得到每个碎片多边形。
 *
 * 允许线头落在另一条线内部（T 形）或多条线共端点（如 Y 形交点分三片）；
 * 悬空线头只产生零面积的来回绕行，会被过滤，不会造出假碎片。
 */
import {
  EPS,
  Pt,
  Seg,
  angleOf,
  eq,
  rectCorners,
  segIntersection,
  signedArea,
  sub,
} from './primitives';

export interface Subdivision {
  /** 碎片多边形，逆时针，坐标与纸样相同。 */
  faces: Pt[][];
  /** 参与细分后的全部原子边（去重），便于格子存疑判定与绘制。 */
  edges: Seg[];
  /** 仅裁线产生的原子边（不含纸边）。 */
  cutEdges: Seg[];
}

interface HalfEdge {
  origin: Pt;
  twin: HalfEdge;
  next: HalfEdge;
  face: number;
  isCut: boolean;
}

/** 在每条线段上收集自身端点与所有交点，切分成原子边。 */
function splitAtIntersections(segs: Seg[], isCut: boolean[]): { edge: Seg; isCut: boolean }[] {
  const out: { edge: Seg; isCut: boolean }[] = [];

  segs.forEach((s, idx) => {
    const hits: { t: number; p: Pt }[] = [
      { t: 0, p: s.a },
      { t: 1, p: s.b },
    ];
    segs.forEach((other, j) => {
      if (idx === j) return;
      const hit = segIntersection(s, other);
      if (hit) hits.push({ t: hit.t1, p: hit.p });
    });
    hits.sort((u, v) => u.t - v.t);

    const kept: Pt[] = [];
    for (const h of hits) {
      if (kept.length === 0 || !eq(kept[kept.length - 1], h.p)) kept.push(h.p);
    }
    for (let k = 0; k + 1 < kept.length; k++) {
      if (!eq(kept[k], kept[k + 1])) {
        out.push({ edge: { a: kept[k], b: kept[k + 1] }, isCut: isCut[idx] });
      }
    }
  });

  return out;
}

// 顶点归并键：坐标量化到 EPS 网格。
function keyOf(p: Pt): string {
  return `${Math.round(p.x / EPS) * EPS},${Math.round(p.y / EPS) * EPS}`;
}

export function subdivide(paper: { width: number; height: number }, cuts: Seg[]): Subdivision {
  const corners = rectCorners({
    x0: 0,
    y0: 0,
    x1: paper.width,
    y1: paper.height,
  });
  const boundary: Seg[] = corners.map((c, i) => ({ a: c, b: corners[(i + 1) % 4] }));

  const all = [...boundary.map((e) => ({ s: e, cut: false })), ...cuts.map((s) => ({ s: s, cut: true }))];
  const atomic = splitAtIntersections(
    all.map((x) => x.s),
    all.map((x) => x.cut),
  );

  // 顶点归并。
  const vertexMap = new Map<string, Pt>();
  const intern = (p: Pt): Pt => {
    const k = keyOf(p);
    const ex = vertexMap.get(k);
    if (ex) return ex;
    vertexMap.set(k, p);
    return p;
  };

  // 建半边。
  const outgoing = new Map<string, HalfEdge[]>();
  const halfEdges: HalfEdge[] = [];

  const ensureList = (p: Pt): HalfEdge[] => {
    const k = keyOf(p);
    let list = outgoing.get(k);
    if (!list) {
      list = [];
      outgoing.set(k, list);
    }
    return list;
  };

  for (const { edge, isCut } of atomic) {
    const a = intern(edge.a);
    const b = intern(edge.b);
    const h: HalfEdge = { origin: a, twin: null as unknown as HalfEdge, next: null as unknown as HalfEdge, face: -1, isCut };
    const th: HalfEdge = { origin: b, twin: h, next: null as unknown as HalfEdge, face: -1, isCut };
    h.twin = th;
    halfEdges.push(h, th);
    ensureList(a).push(h);
    ensureList(b).push(th);
  }

  // 每个顶点的出边按方向角逆时针排序。
  for (const list of outgoing.values()) {
    list.sort((h1, h2) => angleOf(sub(h1.twin.origin, h1.origin)) - angleOf(sub(h2.twin.origin, h2.origin)));
  }

  // next(h) = 顶点 h.b 的出边中，twin(h) 的前一条（循环）。
  for (const h of halfEdges) {
    const list = outgoing.get(keyOf(h.twin.origin))!;
    const idx = list.indexOf(h.twin);
    h.next = list[(idx - 1 + list.length) % list.length];
  }

  // 绕行取面：每条未访问的半边出发，沿 next 走到回到起点形成一个环。
  const faces: Pt[][] = [];
  for (const start of halfEdges) {
    if (start.face !== -1) continue;
    const walk: HalfEdge[] = [];
    let cur: HalfEdge = start;
    while (cur.face === -1) {
      walk.push(cur);
      cur.face = -2; // 本次绕行临时占用
      cur = cur.next;
    }
    let ring = walk;
    if (cur !== start) {
      // 走到悬空线头或已成型的环：截取闭合段，其余半边复位，允许后续重新绕行。
      const cut = walk.indexOf(cur);
      ring = cut >= 0 ? walk.slice(cut) : [];
      walk.forEach((h) => {
        if (!ring.includes(h)) h.face = -1;
      });
    }
    if (ring.length === 0) continue;
    const faceId = faces.length;
    ring.forEach((h) => (h.face = faceId));
    faces.push(ring.map((h) => h.origin));
  }

  // 内部面逆时针（有向面积为正）；外环顺时针、悬空线零面积，一并过滤。
  // 悬空线头会在面环里夹一段零面积往返（夹缝），先剔除这类顶点再判面积。
  const stripSlits = (poly: Pt[]): Pt[] => {
    const out: Pt[] = [];
    for (const p of poly) {
      while (out.length >= 2 && eq(out[out.length - 2], p)) {
        out.pop(); // 沿原边退回：夹缝折返
      }
      const last = out[out.length - 1];
      if (!last || !eq(last, p)) out.push(p);
    }
    // 首尾处也可能折返。
    while (out.length >= 2 && eq(out[0], out[out.length - 1])) out.pop();
    return out;
  };

  const inner = faces
    .map(stripSlits)
    .filter((poly) => poly.length >= 3 && signedArea(poly) > 1e-7);

  const cutEdges = atomic.filter((x) => x.isCut).map((x) => x.edge);
  const edges = atomic.map((x) => x.edge);

  return { faces: inner, edges, cutEdges };
}
