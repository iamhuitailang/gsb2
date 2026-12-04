// 口型时间轴核心逻辑（纯函数，不依赖 DOM，可在 node 下测试）

export interface Viseme {
  id: string;
  syllable: string;   // 对应音节
  start: number;      // 秒
  end: number;        // 秒
  locked: boolean;    // 锁定：编辑时保留原定时刻
  color: string;
  keptOriginal?: boolean; // 剪切后仍保留原定时刻（需明确标出）
  clamped?: boolean;      // 压缩时触到最短时长下限（相对比例超长）
}

/** 口型最短时长下限（秒） */
export const MIN_DURATION = 0.12;
/** 相邻判定的容差（秒）：小于该间距视为“挤到邻居” */
export const CROWD_GAP = 0.05;
const EPS = 1e-9;
/** 微秒级取整，避免 5.5-0.8=4.6999… 这类浮点毛边 */
const r6 = (t: number): number => Math.round(t * 1e6) / 1e6;

const PALETTE = [
  '#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4',
  '#42d4f4', '#f032e6', '#bfef45', '#469990', '#9a6324',
];

/** 固定样例：含两个锁定点（1.6–2.0 与 4.0–4.5），之间是 2–4 秒的三段 */
export function sampleVisemes(): Viseme[] {
  const rows: Array<[string, number, number, boolean]> = [
    ['ma', 0.0, 0.4, false],
    ['mi', 0.4, 0.8, false],
    ['mu', 0.8, 1.2, false],
    ['ka', 1.2, 1.6, false],
    ['sa', 1.6, 2.0, true],   // 锁定点 A（右缘 = 2.0）
    ['ta', 2.0, 2.5, false],  // ┐
    ['ne', 2.5, 3.0, false],  // ├ 2–4 秒的三段
    ['ro', 3.0, 4.0, false],  // ┘
    ['wa', 4.0, 4.5, true],   // 锁定点 B（左缘 = 4.0）
    // 4.5–5.5 为空白，可供剪切
    ['ya', 5.5, 5.9, false],
    ['re', 5.9, 6.3, false],
    ['ko', 6.3, 6.8, true],   // 又一个锁定口型：剪切后保留原定时刻
  ];
  return rows.map(([syllable, start, end, locked], i) => ({
    id: `v${i}`,
    syllable,
    start,
    end,
    locked,
    color: PALETTE[i % PALETTE.length],
  }));
}

export interface CutResult {
  visemes: Viseme[];
  /** 剪切造成的挤压提示（锁定口型与邻居过近或重叠） */
  warnings: string[];
}

/** 剪掉 [cutStart, cutEnd) 一段（通常是空白）。之后未锁定的口型前移，锁定的保留原定时刻并标出。 */
export function cutRange(input: Viseme[], cutStart: number, cutEnd: number): CutResult {
  if (!(cutEnd > cutStart)) throw new Error('剪切范围为空');
  const dur = cutEnd - cutStart;
  const out: Viseme[] = [];
  for (const v of input) {
    if (v.end <= cutStart + EPS) { out.push({ ...v }); continue; }
    if (v.start >= cutEnd - EPS) {
      // 完全在剪切段之后：锁定的不动并标出，其余前移
      out.push(v.locked
        ? { ...v, keptOriginal: true }
        : { ...v, start: r6(v.start - dur), end: r6(v.end - dur) });
      continue;
    }
    // 与剪切段相交
    if (v.locked) { out.push({ ...v, keptOriginal: true }); continue; }
    const ns = v.start < cutStart ? v.start : cutStart;
    const ne = v.end > cutEnd ? r6(v.end - dur) : cutStart;
    if (ne - ns > EPS) out.push({ ...v, start: ns, end: ne });
    // 完全落入剪切段的直接丢弃
  }
  out.sort((a, b) => a.start - b.start);
  return { visemes: out, warnings: crowdWarnings(out) };
}

/** 检查相邻口型是否挤在一起（重叠或间距小于容差），返回提示文字 */
export function crowdWarnings(vs: Viseme[]): string[] {
  const warnings: string[] = [];
  const sorted = [...vs].sort((a, b) => a.start - b.start);
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1], cur = sorted[i];
    const gap = cur.start - prev.end;
    if (gap < CROWD_GAP - EPS && (prev.keptOriginal || cur.keptOriginal)) {
      const kept = prev.keptOriginal ? prev : cur;
      warnings.push(
        `「${kept.syllable}」保留了原定时刻 ${kept.start.toFixed(2)}s，` +
        `与邻居「${(kept === prev ? cur : prev).syllable}」` +
        (gap < -EPS ? `重叠 ${(-gap).toFixed(2)}s` : `间距仅 ${Math.max(gap, 0).toFixed(2)}s`)
      );
    }
  }
  return warnings;
}

export interface CompressResult {
  visemes: Viseme[];
  /** 触到下限、相对比例超长的段 */
  clamped: Viseme[];
}

/**
 * 把两个锁定点之间的口型等比压到 targetSeconds。
 * 区间 = [左锁定的end, 右锁定的start]，左缘锚定不动，锁定口型本身不动。
 * 某段压后短于 MIN_DURATION 时钳到下限并标记 clamped。
 */
export function compressBetween(
  input: Viseme[], leftLockId: string, rightLockId: string, targetSeconds: number,
): CompressResult {
  const left = input.find(v => v.id === leftLockId);
  const right = input.find(v => v.id === rightLockId);
  if (!left || !right || !left.locked || !right.locked) throw new Error('需要两个锁定点');
  const t0 = left.end, t1 = right.start;
  if (!(t1 > t0)) throw new Error('锁定点顺序或间距无效');
  if (!(targetSeconds > 0)) throw new Error('目标时长必须为正');
  const f = targetSeconds / (t1 - t0);

  const clamped: Viseme[] = [];
  const out = input.map(v => {
    if (v.locked || v.start < t0 - EPS || v.end > t1 + EPS) return { ...v };
    const ns = r6(t0 + (v.start - t0) * f);
    let ne = r6(t0 + (v.end - t0) * f);
    let hit = false;
    if (ne - ns < MIN_DURATION - EPS) { ne = r6(ns + MIN_DURATION); hit = true; }
    const nv = { ...v, start: ns, end: ne, clamped: hit };
    if (hit) clamped.push(nv);
    return nv;
  });
  return { visemes: out, clamped };
}

export interface ClickEvent {
  time: number;      // 相对选区起点的秒数
  id: string;
  syllable: string;
}

/**
 * 试听用点击序列：只取与选区相交的口型，时间从选区起点算起。
 * 相邻口型的交接点只出现一次（按时间去重）。
 */
export function previewClicks(vs: Viseme[], selStart: number, selEnd: number): ClickEvent[] {
  const seen = new Set<number>();
  const events: ClickEvent[] = [];
  const sorted = [...vs].sort((a, b) => a.start - b.start);
  for (const v of sorted) {
    if (v.end <= selStart + EPS || v.start >= selEnd - EPS) continue;
    const t = Math.round((Math.max(v.start, selStart) - selStart) / EPS) * EPS;
    const key = Math.round(t * 1e6);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push({ time: t, id: v.id, syllable: v.syllable });
  }
  return events.sort((a, b) => a.time - b.time);
}

/** 所有口型边界的去重序列（相邻交接只算一次），供刻度渲染与测试 */
export function boundaries(vs: Viseme[]): number[] {
  const times = vs.flatMap(v => [v.start, v.end]).sort((a, b) => a - b);
  const out: number[] = [];
  for (const t of times) {
    if (out.length === 0 || t - out[out.length - 1] > 1e-6) out.push(t);
  }
  return out;
}

/** 时间轴总时长（渲染用） */
export function totalDuration(vs: Viseme[]): number {
  return vs.reduce((m, v) => Math.max(m, v.end), 0);
}
