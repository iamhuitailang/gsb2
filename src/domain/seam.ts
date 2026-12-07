import type { ConfirmedSeam, EdgeSpec, FragmentSpec, SeamAnalysis, SeamPoint, SideId } from './types';

function inGap(edge: EdgeSpec, p: number): boolean {
  return edge.gaps.some((g) => p >= g.from && p < g.to);
}

function hasMark(edge: EdgeSpec, p: number): boolean {
  return edge.marks.includes(p);
}

/**
 * 在给定 offset 下核对两条边。
 * offset：A 边边头接缝坐标为 0 时，B 边边头所在的接缝坐标；
 * 因 B 边头反向，B 边上记号 p 落到接缝坐标 p + offset。
 */
export function analyzeSeam(
  edgeA: EdgeSpec,
  edgeB: EdgeSpec,
  sideA: SideId,
  sideB: SideId,
  offset: number,
  rotationB: number,
): SeamAnalysis {
  const la = edgeA.length;
  const lb = edgeB.length;
  const bStart = offset;
  const bEnd = offset + lb;
  const overlapStart = Math.max(0, bStart);
  const overlapEnd = Math.min(la, bEnd);
  const overlap = Math.max(0, overlapEnd - overlapStart);

  const points: SeamPoint[] = [];
  const coords = new Set<number>();
  edgeA.marks.forEach((p) => coords.add(p));
  edgeB.marks.forEach((p) => coords.add(p + offset));

  for (const s of [...coords].sort((x, y) => x - y)) {
    const aMark = hasMark(edgeA, s);
    const pb = s - offset;
    const bCovered = pb >= 0 && pb < lb;
    const bMark = bCovered && hasMark(edgeB, pb);
    const gap =
      (s >= 0 && s < la && inGap(edgeA, s)) || (bCovered && inGap(edgeB, pb));
    // 落在任一边界外：对应边根本没有覆盖，按未知处理，不能当成已知空白
    const outside = s < 0 || s >= la || !bCovered;

    let verdict: SeamPoint['verdict'];
    if (aMark && bMark) {
      verdict = 'aligned';
    } else if (gap || outside) {
      verdict = 'unknown';
    } else {
      // 一边有记号、另一边是能看清的空白（不是缺口、也不是界外）：间距矛盾
      verdict = 'contradiction';
    }
    points.push({ s, aMark, bMark, gap, verdict });
  }

  const alignedCount = points.filter((p) => p.verdict === 'aligned').length;
  const contradictionCount = points.filter((p) => p.verdict === 'contradiction').length;
  const unknownCount = points.filter((p) => p.verdict === 'unknown').length;

  return {
    sideA,
    sideB,
    offset,
    rotationB,
    points,
    alignedCount,
    contradictionCount,
    unknownCount,
    uncoveredA: la - overlap,
    uncoveredB: lb - overlap,
    viable: contradictionCount === 0,
    hasAlignment: alignedCount > 0,
  };
}

export interface Candidate extends SeamAnalysis {
  /** 便于 UI 引用的稳定标识 */
  key: string;
}

/**
 * 枚举两段边所有整数错位的摆法。
 * 只保留两边至少有一格覆盖的 offset；按“可接且有对齐 → 可接但全未知 → 有矛盾”排序。
 */
export function enumerateCandidates(
  edgeA: EdgeSpec,
  edgeB: EdgeSpec,
  sideA: SideId,
  sideB: SideId,
  rotationB: number,
): Candidate[] {
  const out: Candidate[] = [];
  // B 边头坐标 offset 落在 [-(lb-1), la-1] 时两边才有重叠
  for (let offset = -(edgeB.length - 1); offset <= edgeA.length - 1; offset++) {
    const a = analyzeSeam(edgeA, edgeB, sideA, sideB, offset, rotationB);
    out.push({ ...a, key: `${sideA}-${sideB}-o${offset}` });
  }
  return out.sort((x, y) => {
    const rank = (c: Candidate) => (c.viable && c.hasAlignment ? 0 : c.viable ? 1 : 2);
    if (rank(x) !== rank(y)) return rank(x) - rank(y);
    return x.offset - y.offset;
  });
}

/** 离给定 offset 最近的、无矛盾且至少有一对记号对齐的摆法 */
export function nearestViable(candidates: Candidate[], offset: number): Candidate | undefined {
  return candidates
    .filter((c) => c.viable && c.hasAlignment)
    .sort((a, b) => Math.abs(a.offset - offset) - Math.abs(b.offset - offset))[0];
}

/** 并查集：按已确认接缝维护残片连通分量（即“接成的整体”） */
export class FragmentGroups {
  private parent = new Map<string, string>();

  add(id: string): void {
    if (!this.parent.has(id)) this.parent.set(id, id);
  }

  find(id: string): string {
    let root = id;
    while (this.parent.get(root) !== root) {
      root = this.parent.get(root)!;
    }
    let cur = id;
    while (this.parent.get(cur) !== root) {
      const next = this.parent.get(cur)!;
      this.parent.set(cur, root);
      cur = next;
    }
    return root;
  }

  union(a: string, b: string): void {
    this.add(a);
    this.add(b);
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(rb, ra);
  }

  sameGroup(a: string, b: string): boolean {
    return this.find(a) === this.find(b);
  }

  members(root: string): string[] {
    return [...this.parent.keys()].filter((id) => this.find(id) === root);
  }

  static fromSeams(fragments: FragmentSpec[], seams: ConfirmedSeam[]): FragmentGroups {
    const g = new FragmentGroups();
    fragments.forEach((f) => g.add(f.id));
    seams.forEach((s) => g.union(s.fragmentA, s.fragmentB));
    return g;
  }
}

/** 在已确认接缝图上找两片之间的接缝路径（BFS），用于回接合不拢时把已有路径点出来 */
export function seamPath(
  seams: ConfirmedSeam[],
  from: string,
  to: string,
): { fragments: string[]; seams: ConfirmedSeam[] } | undefined {
  const adj = new Map<string, { to: string; seam: ConfirmedSeam }[]>();
  for (const s of seams) {
    if (!adj.has(s.fragmentA)) adj.set(s.fragmentA, []);
    if (!adj.has(s.fragmentB)) adj.set(s.fragmentB, []);
    adj.get(s.fragmentA)!.push({ to: s.fragmentB, seam: s });
    adj.get(s.fragmentB)!.push({ to: s.fragmentA, seam: s });
  }
  const prev = new Map<string, { from: string; seam: ConfirmedSeam }>();
  const queue = [from];
  prev.set(from, { from: '', seam: undefined as unknown as ConfirmedSeam });
  while (queue.length) {
    const cur = queue.shift()!;
    if (cur === to) break;
    for (const e of adj.get(cur) ?? []) {
      if (!prev.has(e.to)) {
        prev.set(e.to, { from: cur, seam: e.seam });
        queue.push(e.to);
      }
    }
  }
  if (!prev.has(to) || from === to) return undefined;
  const fragments: string[] = [];
  const pathSeams: ConfirmedSeam[] = [];
  let cur = to;
  while (cur !== from) {
    fragments.unshift(cur);
    const step = prev.get(cur)!;
    pathSeams.unshift(step.seam);
    cur = step.from;
  }
  fragments.unshift(from);
  return { fragments, seams: pathSeams };
}
