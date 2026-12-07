import { CELL, heightAt } from './constants.ts';
import type {
  CellTouch,
  DragPath,
  HeightSample,
  MarkKind,
  ProbeConfig,
  SweepResult,
  TouchLevel,
  Vec2,
} from '../types.ts';

function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** 折线总长 */
export function pathLength(path: DragPath): number {
  let L = 0;
  for (let i = 1; i < path.length; i++) L += dist(path[i - 1], path[i]);
  return L;
}

/** 把折线按弧长等距重采样,返回弧长 s -> 点 的样本 */
export function samplePath(path: DragPath, step: number): { s: number; p: Vec2; tangent: Vec2 }[] {
  if (path.length < 2) return [];
  const total = pathLength(path);
  const n = Math.max(1, Math.ceil(total / step));
  const out: { s: number; p: Vec2; tangent: Vec2 }[] = [];

  let seg = 0;
  let segStart = 0;
  for (let k = 0; k <= n; k++) {
    const s = Math.min(total, (k * total) / n);
    while (seg < path.length - 2 && s > segStart + dist(path[seg], path[seg + 1])) {
      segStart += dist(path[seg], path[seg + 1]);
      seg++;
    }
    const a = path[seg];
    const b = path[seg + 1];
    const segLen = dist(a, b) || 1e-12;
    const u = (s - segStart) / segLen;
    out.push({
      s,
      p: { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u },
      tangent: { x: (b.x - a.x) / segLen, y: (b.y - a.y) / segLen },
    });
  }
  return out;
}

/** 触针底面在某点的平均高度:沿垂直触线方向取宽度 w 的横向样本平均 */
export function probeMeanHeight(
  cells: readonly MarkKind[],
  size: number,
  p: Vec2,
  tangent: Vec2,
  width: number,
): number {
  const nx = -tangent.y;
  const ny = tangent.x;
  // 横向至少取 9 个样本,且每单位格 4 个,保证窄沟不被漏采
  const n = Math.max(9, Math.ceil(width * 4));
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const off = -width / 2 + (width * (i + 0.5)) / n;
    sum += heightAt(cells, size, p.x + nx * off, p.y + ny * off);
  }
  return sum / n;
}

/**
 * 线段 (p0->p1) 与轴对齐矩形的参数交叠区间 [t0,t1](沿线段参数 t∈[0,1]);
 * 不相交返回 null。Liang–Barsky 裁剪。
 */
function segRectInterval(
  p0: Vec2,
  p1: Vec2,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
): [number, number] | null {
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  let t0 = 0;
  let t1 = 1;
  const checks: [number, number][] = [
    [-dx, p0.x - x0],
    [dx, x1 - p0.x],
    [-dy, p0.y - y0],
    [dy, y1 - p0.y],
  ];
  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) return null;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }
  return [t0, t1];
}

interface CellSpan {
  row: number;
  col: number;
  s0: number;
  s1: number;
}

/** 求触针中心折线与每个格子(整格/内缩特征区)的弧长交叠区间 */
function cellSpans(path: DragPath, size: number): { full: CellSpan[]; feature: CellSpan[] } {
  const full: CellSpan[] = [];
  const feature: CellSpan[] = [];
  const m = CELL * 0.12;

  let sBase = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const segLen = dist(a, b);
    for (let row = 0; row < size; row++) {
      for (let col = 0; col < size; col++) {
        const gx0 = col * CELL;
        const gy0 = row * CELL;
        const tf = segRectInterval(a, b, gx0, gx0 + CELL, gy0, gy0 + CELL);
        if (tf) full.push({ row, col, s0: sBase + tf[0] * segLen, s1: sBase + tf[1] * segLen });
        const tr = segRectInterval(a, b, gx0 + m, gx0 + CELL - m, gy0 + m, gy0 + CELL - m);
        if (tr) feature.push({ row, col, s0: sBase + tr[0] * segLen, s1: sBase + tr[1] * segLen });
      }
    }
    sBase += segLen;
  }
  return { full: mergeSpans(full), feature: mergeSpans(feature) };
}

function mergeSpans(spans: CellSpan[]): CellSpan[] {
  const key = new Map<string, CellSpan>();
  for (const sp of spans) {
    const k = `${sp.row}:${sp.col}`;
    const prev = key.get(k);
    if (!prev) key.set(k, { ...sp });
    else {
      prev.s0 = Math.min(prev.s0, sp.s0);
      prev.s1 = Math.max(prev.s1, sp.s1);
    }
  }
  return [...key.values()];
}

/**
 * 执行一次触线模拟。
 *
 * 区分「擦边 graze」与「跨过 cross」:
 *  - 触针中心折线进入格子的内缩特征区 => 真正跨过该格的记号(cross)
 *  - 只碰到整格边界、未进入特征区 => 擦着边(graze)
 * 空格没有特征区,进入整格即记为 graze(平面接触)。
 */
export function sweep(symbol: { cells: MarkKind[]; size: number }, path: DragPath, probe: ProbeConfig): SweepResult {
  const L = pathLength(path);
  const stations = samplePath(path, probe.step);

  // —— 高度剖面(按触针宽度平均)——
  const profile: HeightSample[] = stations.map(({ s, p, tangent }) => ({
    s,
    h: probeMeanHeight(symbol.cells, symbol.size, p, tangent, probe.width),
    hCenter: heightAt(symbol.cells, symbol.size, p.x, p.y),
  }));

  // —— 逐格接触级别与先后 ——
  const { full, feature } = cellSpans(path, symbol.size);
  const featKey = new Map(feature.map((f) => [`${f.row}:${f.col}`, f]));
  const touched: CellTouch[] = [];
  for (const sp of full) {
    const kind = symbol.cells[sp.row * symbol.size + sp.col];
    let level: TouchLevel = 'graze';
    let s0 = sp.s0;
    const f = featKey.get(`${sp.row}:${sp.col}`);
    if (f && kind !== 'blank') {
      level = 'cross';
      s0 = f.s0;
    }
    touched.push({
      row: sp.row,
      col: sp.col,
      kind,
      level,
      t0: probe.speed > 0 ? s0 / probe.speed : 0,
      t1: probe.speed > 0 ? sp.s1 / probe.speed : 0,
    });
  }
  touched.sort((a, b) => a.t0 - b.t0 || a.row - b.row || a.col - b.col);

  return {
    touched,
    profile,
    duration: probe.speed > 0 ? L / probe.speed : 0,
    pathLength: L,
  };
}
