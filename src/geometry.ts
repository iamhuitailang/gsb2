// 波形中线几何：周期折线的相位化求值、厚度带、间隙场、区间划分与错位搜索
import type {
  ContactConfig,
  OverlapConfig,
  RowConfig,
  Segment,
  ShiftCandidate,
} from './types';

/** 折线归一化：按 x 升序、去重，并保证 0 与 pitch 处都有顶点（周期闭合） */
export function normalizeShape(
  raw: { x: number; y: number }[],
  pitch: number,
): { x: number; y: number }[] {
  const pts = raw
    .map((p) => ({ x: clamp(p.x, 0, pitch), y: p.y }))
    .sort((a, b) => a.x - b.x);
  const out: { x: number; y: number }[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.x - p.x) < 1e-12) last.y = p.y;
    else out.push({ ...p });
  }
  if (!out.length || out[0].x > 1e-12) out.unshift({ x: 0, y: out[0]?.y ?? 0 });
  const end = out[out.length - 1];
  if (pitch - end.x > 1e-12) out.push({ x: pitch, y: end.y });
  return out;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/**
 * 周期折线在长尺坐标 x 处的中线高度（不含 baseY / 翻面）。
 * 相位由 startX 决定：phi = x - startX，对 pitch 取模（负值也正确处理）。
 */
export function centerlineY(row: RowConfig, x: number): number {
  const { pitch, startX, shape } = row;
  const phase = modulo(x - startX, pitch);
  const pts = shape;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (phase <= b.x + 1e-12) {
      const t = b.x === a.x ? 0 : (phase - a.x) / (b.x - a.x);
      return a.y + (b.y - a.y) * t;
    }
  }
  return pts[pts.length - 1].y;
}

function modulo(v: number, m: number): number {
  return ((v % m) + m) % m;
}

/** 一排瓦在长尺坐标 x 处的实际中线高度（含基准、翻面镜像） */
export function rowCenterY(row: RowConfig, x: number): number {
  const y = centerlineY(row, x);
  return row.baseY + (row.flipped ? -y : y);
}

/** 厚度带的上/下边界（沿垂直方向展开半厚） */
export function rowBand(row: RowConfig, x: number): { top: number; bottom: number } {
  const c = rowCenterY(row, x);
  const h = row.thickness / 2;
  return { top: c + h, bottom: c - h };
}

/** x 是否落在该排的裁切窗口内 */
export function isWithinRow(row: RowConfig, x: number): boolean {
  return x >= row.cutLeft && x <= row.cutRight;
}

/**
 * 重叠段内两排厚度带之间的间隙。
 * 约定：正值 = 留有间隙，0 = 正好贴合，负值 = 相碰穿入（取绝对值为穿深）。
 * B 经 shift / lift 变换后与 A 比较。
 */
export function gapAt(
  rowA: RowConfig,
  rowB: RowConfig,
  overlap: OverlapConfig,
  x: number,
): number {
  const shiftedB: RowConfig = {
    ...rowB,
    startX: rowB.startX + overlap.shift,
    cutLeft: rowB.cutLeft + overlap.shift,
    cutRight: rowB.cutRight + overlap.shift,
    baseY: rowB.baseY + overlap.lift,
  };
  const bandA = rowBand(rowA, x);
  const bandB = rowBand(shiftedB, x);
  // A 在 B 上方：A 底面减 B 顶面。正=留有间隙，0=贴合，负=穿入
  return bandA.bottom - bandB.top;
}

/**
 * 把重叠段切成贴合 / 穿入 / 间隙区间。
 *
 * 间隙场是分段线性函数，其折线来自两排折线相位在本段内的全部断点；
 * 每个线性小区间内最小值出现在端点，因此按端点符号归类即可精确划分，
 * 切换厚度或容差后重算即可“找回”同样的区间结构。
 */
export function analyzeSegments(
  rowA: RowConfig,
  rowB: RowConfig,
  overlap: OverlapConfig,
  contact: ContactConfig,
  samplesPerPitch = 96,
): Segment[] {
  const [lo, hi] = boundedOverlap(rowA, rowB, overlap);
  if (hi <= lo) return [];

  const breaks = collectBreaks(rowA, rowB, overlap, lo, hi, samplesPerPitch);
  const classify = (g: number): Segment['kind'] =>
    g < -1e-9 ? 'penetrate' : g <= contact.tolerance + 1e-9 ? 'contact' : 'gap';

  // 先在每个线性单元内按 g=0、g=tolerance 精确切开，再逐段归类
  const cells: { from: number; to: number; kind: Segment['kind']; minGap: number; maxGap: number }[] = [];
  for (let i = 1; i < breaks.length; i++) {
    const x0 = breaks[i - 1];
    const x1 = breaks[i];
    if (x1 - x0 < 1e-12) continue;
    const g0 = gapAt(rowA, rowB, overlap, x0);
    const g1 = gapAt(rowA, rowB, overlap, x1);

    // 线性插值求 g(x)=target 的交点（落在单元内部时）
    const cuts: number[] = [];
    for (const target of [0, contact.tolerance]) {
      if ((g0 - target) * (g1 - target) < -1e-12) {
        cuts.push(x0 + ((target - g0) / (g1 - g0)) * (x1 - x0));
      }
    }
    const points = [x0, ...cuts.sort((a, b) => a - b), x1];
    for (let j = 1; j < points.length; j++) {
      const a = points[j - 1];
      const b = points[j];
      if (b - a < 1e-12) continue;
      const ga = gapAt(rowA, rowB, overlap, a);
      const gb = gapAt(rowA, rowB, overlap, b);
      cells.push({
        from: a,
        to: b,
        kind: classify((ga + gb) / 2),
        minGap: Math.min(ga, gb),
        maxGap: Math.max(ga, gb),
      });
    }
  }

  const segs: Segment[] = [];
  for (const cell of cells) {
    const last = segs[segs.length - 1];
    if (last && last.kind === cell.kind) {
      last.to = cell.to;
      last.minGap = Math.min(last.minGap, cell.minGap);
      last.maxGap = Math.max(last.maxGap, cell.maxGap);
    } else {
      segs.push({ ...cell });
    }
  }
  return segs;
}

/** 两排裁切窗口与重叠段三者的公共范围 */
export function boundedOverlap(
  rowA: RowConfig,
  rowB: RowConfig,
  overlap: OverlapConfig,
): [number, number] {
  const bLeft = rowB.cutLeft + overlap.shift;
  const bRight = rowB.cutRight + overlap.shift;
  const lo = Math.max(overlap.left, rowA.cutLeft, bLeft);
  const hi = Math.min(overlap.right, rowA.cutRight, bRight);
  return hi > lo ? [lo, hi] : [lo, lo];
}

/**
 * 收集间隙场在 [lo, hi] 内的全部折线断点：
 * 两排各自的周期折线相位断点 + 均匀细分采样点（兜底，保证线性假设下不漏判）。
 */
function collectBreaks(
  rowA: RowConfig,
  rowB: RowConfig,
  overlap: OverlapConfig,
  lo: number,
  hi: number,
  samplesPerPitch: number,
): number[] {
  const set = new Set<number>();
  set.add(lo);
  set.add(hi);

  const addRowBreaks = (row: RowConfig, shifted: boolean) => {
    const pitch = row.pitch;
    const startX = row.startX + (shifted ? overlap.shift : 0);
    const localXs = row.shape.map((p) => p.x);
    const kMin = Math.floor((lo - startX) / pitch) - 1;
    const kMax = Math.ceil((hi - startX) / pitch) + 1;
    for (let k = kMin; k <= kMax; k++) {
      for (const lx of localXs) {
        const x = startX + k * pitch + lx;
        if (x >= lo && x <= hi) set.add(x);
      }
    }
  };
  addRowBreaks(rowA, false);
  addRowBreaks(rowB, true);

  const finePitch = Math.min(rowA.pitch, rowB.pitch) / samplesPerPitch;
  for (let x = lo; x < hi; x += finePitch) set.add(x);
  return [...set].sort((a, b) => a - b);
}

/**
 * 固定一个搭接点（anchorX 长尺坐标，要求该点当前落在公共范围内），
 * 在 [shiftMin, shiftMax] 内扫描错位，给出并列方案。
 *
 * “固定搭接点”：要求 anchorX 处在候选错位下保持贴合（间隙 <= tolerance），
 * 即两排在该点的相对位置不脱开；在此约束下优化全段穿入与间隙。
 */
export function searchShifts(
  rowA: RowConfig,
  rowB: RowConfig,
  overlap: OverlapConfig,
  contact: ContactConfig,
  anchorX: number,
  shiftRange: [number, number],
  stepCount = 400,
): ShiftCandidate[] {
  const [lo, hi] = boundedOverlap(rowA, rowB, overlap);
  const candidates: ShiftCandidate[] = [];
  const [sMin, sMax] = shiftRange;
  const step = (sMax - sMin) / stepCount;

  for (let i = 0; i <= stepCount; i++) {
    const shift = sMin + i * step;
    const cand: OverlapConfig = { ...overlap, shift };
    const [cLo, cHi] = boundedOverlap(rowA, rowB, cand);
    if (cHi - cLo < (hi - lo) * 0.5) continue; // 公共范围缩太多的方案丢弃

    const anchorGap = gapAt(rowA, rowB, cand, anchorX);
    if (anchorGap > contact.tolerance + 1e-9) continue; // 固定点脱开，不满足约束

    const segs = analyzeSegments(rowA, rowB, cand, contact, 48);
    let penetrateLength = 0;
    let gapLength = 0;
    let contactLength = 0;
    let worstGap = Infinity;
    let worstX = anchorX;
    for (const s of segs) {
      const len = s.to - s.from;
      if (s.kind === 'penetrate') penetrateLength += len;
      else if (s.kind === 'gap') gapLength += len;
      else contactLength += len;
      if (s.minGap < worstGap) {
        worstGap = s.minGap;
        worstX = (s.from + s.to) / 2;
      }
    }
    const score = penetrateLength * 1000 + gapLength;
    candidates.push({
      shift,
      score,
      penetrateLength,
      gapLength,
      contactLength,
      worstX,
      worstGap,
      anchorGap,
    });
  }

  candidates.sort((a, b) => a.score - b.score);
  // 相邻错位去重（同方案簇只保留最优），最多返回 8 个并列方案
  const picked: ShiftCandidate[] = [];
  for (const c of candidates) {
    if (picked.every((p) => Math.abs(p.shift - c.shift) > Math.max(step * 4, 1e-6))) {
      picked.push(c);
    }
    if (picked.length >= 8) break;
  }
  return picked;
}

/** 在 [lo, hi] 内按细密度生成采样 x 序列 */
export function sampleXs(lo: number, hi: number, pitch: number, perPitch = 40): number[] {
  const step = pitch / perPitch;
  const xs: number[] = [];
  for (let x = lo; x < hi; x += step) xs.push(x);
  xs.push(hi);
  return xs;
}
