/** 由细分面构建碎片：格子归属、存疑标记、段内编号、重裁后的身份继承。 */
import {
  Pt,
  Rect,
  centroid,
  pointInPolygon,
  segIntersectsRect,
} from '../geometry/primitives';
import { Subdivision } from '../geometry/subdivision';
import {
  CellInfo,
  Fragment,
  FragmentContent,
  PaperDocument,
  TextSegment,
  cellKey,
  identityTransform,
} from './types';

export function cellRect(seg: TextSegment, index: number): Rect {
  const size = seg.cellSize ?? 24;
  return {
    x0: seg.origin.x + index * size,
    y0: seg.origin.y,
    x1: seg.origin.x + (index + 1) * size,
    y1: seg.origin.y + size,
  };
}

export function cellCenter(seg: TextSegment, index: number): Pt {
  const r = cellRect(seg, index);
  return { x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 };
}

/** 展开全部格子，并用裁线原子边标记存疑。 */
export function buildCells(doc: PaperDocument, sub: Subdivision): CellInfo[] {
  const cells: CellInfo[] = [];
  for (const seg of doc.segments) {
    const size = seg.cellSize ?? doc.paper.cellSize;
    for (let i = 0; i < [...seg.text].length; i++) {
      const r = cellRect(seg, i);
      const doubtful = sub.cutEdges.some((e) =>
        segIntersectsRect(e, { x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1 }),
      );
      cells.push({
        segmentId: seg.id,
        index: i,
        char: [...seg.text][i],
        x: r.x0,
        y: r.y0,
        size,
        doubtful,
      });
    }
  }
  return cells;
}

interface FaceCells {
  faceIndex: number;
  cells: CellInfo[];
}

function assignCellsToFaces(cells: CellInfo[], sub: Subdivision, doc: PaperDocument): FaceCells[] {
  const result: FaceCells[] = sub.faces.map((_, i) => ({ faceIndex: i, cells: [] }));
  for (const cell of cells) {
    const seg = doc.segments.find((s) => s.id === cell.segmentId)!;
    const c = cellCenter(seg, cell.index);
    const fi = sub.faces.findIndex((poly) => pointInPolygon(c, poly));
    if (fi >= 0) result[fi].cells.push(cell);
  }
  return result;
}

/** 格心恰好落在边上时，归给角度最小的相邻面，保证每格恰好属于一片。 */
function assignBoundaryCell(cell: CellInfo, sub: Subdivision, doc: PaperDocument): number {
  const seg = doc.segments.find((s) => s.id === cell.segmentId)!;
  const c = cellCenter(seg, cell.index);
  let best = -1;
  let bestD = Infinity;
  sub.faces.forEach((poly, i) => {
    const d = Math.hypot(centroid(poly).x - c.x, centroid(poly).y - c.y);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  return best;
}

function signatureOf(cells: CellInfo[]): string[] {
  return cells.map((c) => cellKey(c.segmentId, c.index)).sort();
}

function buildContents(cells: CellInfo[], doc: PaperDocument): FragmentContent[] {
  const bySeg = new Map<string, CellInfo[]>();
  for (const c of cells) {
    const list = bySeg.get(c.segmentId) ?? [];
    list.push(c);
    bySeg.set(c.segmentId, list);
  }
  const contents: FragmentContent[] = [];
  for (const [segmentId, list] of bySeg) {
    const seg = doc.segments.find((s) => s.id === segmentId)!;
    const sorted = [...list].sort((a, b) => a.index - b.index);
    if (seg.readingEnd === 'end') sorted.reverse();
    // 编号由外层在全部片建好后统一分配，这里先占位。
    contents.push({ segmentId, ordinal: -1, cells: sorted });
  }
  return contents;
}

/**
 * 重建碎片。oldFragments 存在时（重裁/撤销场景）继承 id 与桌面变换：
 * 1. 格子签名完全相等 → 同一片（最常见，未被新裁线碰到的片）；
 * 2. 否则新面质心落在哪个旧片内 → 它是该片被切开后的子女，继承身份；
 *    多个子女中第一个复用旧 id，其余领新 id（idCounter 跳过已存活 id）。
 * 匹配不上的片使用新 id。
 */
export function rebuildFragments(
  doc: PaperDocument,
  sub: Subdivision,
  oldFragments: Fragment[] | undefined,
  idCounter: { next: number },
): Fragment[] {
  const cells = buildCells(doc, sub);
  const assigned = assignCellsToFaces(cells, sub, doc);

  // 兜底：边界格心。
  for (const cell of cells) {
    const placed = assigned.some((f) => f.cells.some((c) => c === cell));
    if (!placed) {
      const fi = assignBoundaryCell(cell, sub, doc);
      assigned[fi].cells.push(cell);
    }
  }

  const oldList = oldFragments ?? [];
  const oldBySignature = new Map<string, Fragment>();
  for (const f of oldList) oldBySignature.set(f.cellSignature.join('|'), f);
  const usedIds = new Set<string>();
  const liveOldIds = new Set(oldList.map((f) => f.id));
  const newId = (): string => {
    let id = `F${idCounter.next++}`;
    while (liveOldIds.has(id) || usedIds.has(id)) id = `F${idCounter.next++}`;
    usedIds.add(id);
    return id;
  };

  const fragments: Fragment[] = sub.faces.map((poly, fi) => {
    const faceCells = assigned[fi].cells;
    const sig = signatureOf(faceCells);
    const c = centroid(poly);

    let inherited: Fragment | undefined = oldBySignature.get(sig.join('|'));
    if (inherited && usedIds.has(inherited.id)) inherited = undefined;
    if (!inherited) {
      inherited = oldList.find(
        (f) => !usedIds.has(f.id) && pointInPolygon(c, f.polygon),
      );
    }

    let id: string;
    let transform;
    if (inherited && !usedIds.has(inherited.id)) {
      id = inherited.id;
      usedIds.add(id);
      transform = { ...inherited.transform };
    } else {
      id = newId();
      transform = identityTransform();
    }

    return {
      id,
      polygon: poly.map((p) => ({ ...p })),
      centroid: c,
      cellSignature: sig,
      contents: buildContents(faceCells, doc),
      transform,
    };
  });

  assignOrdinals(fragments, doc);
  return fragments;
}

/** 同一段被切成多片时，按段的阅读端沿原顺序编号 1..n。 */
export function assignOrdinals(fragments: Fragment[], doc: PaperDocument): void {
  const bySeg = new Map<string, Fragment[]>();
  for (const f of fragments) {
    for (const c of f.contents) {
      const list = bySeg.get(c.segmentId) ?? [];
      list.push(f);
      bySeg.set(c.segmentId, list);
    }
  }
  for (const [segmentId, frags] of bySeg) {
    const seg = doc.segments.find((s) => s.id === segmentId)!;
    const firstIndex = (f: Fragment): number => {
      const content = f.contents.find((c) => c.segmentId === segmentId)!;
      return Math.min(...content.cells.map((c) => c.index));
    };
    const ordered = [...frags].sort((a, b) => firstIndex(a) - firstIndex(b));
    if (seg.readingEnd === 'end') ordered.reverse();
    ordered.forEach((f, i) => {
      const content = f.contents.find((c) => c.segmentId === segmentId)!;
      content.ordinal = i + 1;
    });
  }
}
