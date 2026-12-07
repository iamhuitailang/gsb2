// 覆盖区间分析：
// 对折线的每一条线段 P(t)=P0+t*e（t∈[0,1]），把
//   距离约束 |P-M| ≤ R  与  角度约束 |方位角-heading| ≤ halfAngle
// 全部转化为关于 t 的方程，收集全部根作为分界点。
// 相邻两个根之间两个不等式的真假恒定，取中点判定即可，不做稀疏采样，
// 因此厘米级缺口、拐点相切、跨 0° 扇区都能精确处理。

import {
  DEG,
  Interval,
  Mic,
  Polyline,
  Vec2,
  add,
  angleDiff,
  clamp01,
  dist,
  edgeStarts,
  len,
  pointAt,
  scale,
  sub,
} from './geometry';

/** 根合并的弧长容差（米），远小于 1cm 级缺口，不会吞掉真实短缺口。 */
export const EPS_S = 1e-9;
const EPS_T = 1e-12;
/**
 * 相切点（圆弧/角度边界正好过拐点）浮点误差会造出亚毫米级假缺口/假段，
 * 小于 0.1mm 的一律忽略；真实厘米级缺口比它大两个数量级，不受影响。
 */
const TINY_SEG = 1e-4;

function solveQuadratic(a: number, b: number, c: number): number[] {
  if (Math.abs(a) < 1e-14) {
    if (Math.abs(b) < 1e-14) return [];
    return [-c / b];
  }
  const disc = b * b - 4 * a * c;
  if (disc < -1e-12) return [];
  const s = Math.sqrt(Math.max(0, disc));
  return [(-b - s) / (2 * a), (-b + s) / (2 * a)];
}

/**
 * 单条线段上被扇区覆盖的局部参数区间（t∈[0,1]）。
 * 角度用扇区轴单位向量 u 的点积表达：u·d ≥ cos(α)·|d|，
 * 与 atan2 归一化等价，天然支持 heading 跨 0°（如 350° ± 45°）。
 */
function coverageOnSegment(p0: Vec2, p1: Vec2, m: Mic): Interval[] {
  const e = sub(p1, p0);
  const L = len(e);
  if (L < 1e-12) return [];
  const w = sub(p0, m.pos); // P(t) - M = w + t*e
  const a = L * L;
  const b = 2 * (e.x * w.x + e.y * w.y);
  const c = w.x * w.x + w.y * w.y;
  const R2 = m.range * m.range;

  const crit: number[] = [0, 1];

  // 距离圆边界：|w+t e|² = R²
  for (const t of solveQuadratic(a, b, c - R2)) {
    if (t > EPS_T && t < 1 - EPS_T) crit.push(clamp01(t));
  }

  // 角度边界：(u·d)² = cos²(α)·|d|²
  const alpha = m.halfAngle * DEG;
  const ca = Math.cos(alpha);
  const ux = Math.cos(m.heading * DEG);
  const uy = Math.sin(m.heading * DEG);
  const q0 = ux * w.x + uy * w.y; // u·d 在 t=0
  const q1 = ux * e.x + uy * e.y; // u·d 随 t 的变化率
  const ca2 = ca * ca;
  for (const t of solveQuadratic(q1 * q1 - ca2 * a, 2 * q0 * q1 - ca2 * b, q0 * q0 - ca2 * c)) {
    if (t > EPS_T && t < 1 - EPS_T) crit.push(clamp01(t));
  }
  // 前向条件 u·d = 0（α<90° 时覆盖区必须在轴前方）
  if (Math.abs(q1) > 1e-14) {
    const t = -q0 / q1;
    if (t > EPS_T && t < 1 - EPS_T) crit.push(t);
  }

  crit.sort((x, y) => x - y);
  const roots: number[] = [];
  for (const t of crit) {
    if (!roots.length || Math.abs(t - roots[roots.length - 1]) > EPS_T) roots.push(t);
  }

  // 每个开子区间内真假恒定，中点直接做完整扇区判定
  const local: Interval[] = [];
  for (let i = 0; i < roots.length - 1; i++) {
    const t0 = roots[i];
    const t1 = roots[i + 1];
    if (t1 - t0 <= EPS_T) continue;
    const tm = (t0 + t1) / 2;
    const pm = add(p0, scale(e, tm));
    if (pointInSectorSafe(pm, m)) local.push({ a: t0, b: t1 });
  }
  return mergeT(local);
}

/** 与话筒重合的点角度无定义，按覆盖处理。 */
function pointInSectorSafe(p: Vec2, m: Mic): boolean {
  const d = sub(p, m.pos);
  const r = len(d);
  if (r < 1e-12) return true;
  if (r > m.range + 1e-9) return false;
  const bearing = Math.atan2(d.y, d.x) / DEG;
  return Math.abs(angleDiff(bearing, m.heading)) <= m.halfAngle + 1e-9;
}

function mergeT(ivs: Interval[]): Interval[] {
  if (!ivs.length) return [];
  ivs.sort((x, y) => x.a - y.a);
  const out: Interval[] = [{ ...ivs[0] }];
  for (const iv of ivs.slice(1)) {
    const last = out[out.length - 1];
    if (iv.a <= last.b + EPS_T) last.b = Math.max(last.b, iv.b);
    else out.push({ ...iv });
  }
  return out;
}

/** 一只话筒在整条折线上的几何覆盖弧长区间（米）。 */
export function geometricCoverage(path: Polyline, m: Mic): Interval[] {
  const starts = edgeStarts(path);
  const all: Interval[] = [];
  for (let i = 0; i < path.points.length - 1; i++) {
    const segL = dist(path.points[i], path.points[i + 1]);
    for (const iv of coverageOnSegment(path.points[i], path.points[i + 1], m)) {
      const g: Interval = { a: starts[i] + iv.a * segL, b: starts[i] + iv.b * segL };
      // 丢弃零长度区间（典型：扇区边界只擦过拐点一个点），
      // 但相邻边上的真实覆盖在 mergeS 时仍会跨过拐点正常合并。
      if (g.b - g.a > EPS_S) all.push(g);
    }
  }
  return mergeS(all);
}

export function mergeS(ivs: Interval[]): Interval[] {
  if (!ivs.length) return [];
  const sorted = [...ivs].sort((x, y) => x.a - y.a);
  const out: Interval[] = [{ ...sorted[0] }];
  for (const iv of sorted.slice(1)) {
    const last = out[out.length - 1];
    if (iv.a <= last.b + EPS_S) last.b = Math.max(last.b, iv.b);
    else out.push({ ...iv });
  }
  return out;
}

export function intersectS(xs: Interval[], ys: Interval[]): Interval[] {
  const out: Interval[] = [];
  let i = 0;
  let j = 0;
  while (i < xs.length && j < ys.length) {
    const a = Math.max(xs[i].a, ys[j].a);
    const b = Math.min(xs[i].b, ys[j].b);
    if (b - a > EPS_S) out.push({ a, b });
    if (xs[i].b < ys[j].b) i++;
    else j++;
  }
  return out;
}

/** xs 减去 ys。 */
export function subtractS(xs: Interval[], ys: Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const x of xs) {
    let cur = x.a;
    for (const y of ys) {
      if (y.b <= cur) continue;
      if (y.a >= x.b) break;
      if (y.a > cur) out.push({ a: cur, b: Math.min(y.a, x.b) });
      cur = Math.max(cur, y.b);
      if (cur >= x.b) break;
    }
    if (cur < x.b) out.push({ a: cur, b: x.b });
  }
  return mergeS(out);
}

/** [0, total] 上未被覆盖的缺口区间（剔除相切点造成的亚毫米假缺口）。 */
export function gapsOf(covered: Interval[], total: number): Interval[] {
  return subtractS([{ a: 0, b: total }], mergeS(covered)).filter((g) => g.b - g.a >= TINY_SEG);
}

export function unionS(xs: Interval[], ys: Interval[]): Interval[] {
  return mergeS([...xs, ...ys]);
}

export function pointInIntervals(s: number, ivs: Interval[]): boolean {
  return ivs.some((iv) => s >= iv.a - EPS_S && s <= iv.b + EPS_S);
}

// ---- 时间与排班 ----

export interface TimeWindow {
  /** 相对走位开始的秒数。 */
  on: number;
  off: number;
}

/**
 * 把话筒的工作时段换算成路线弧长区间。
 * 走位匀速 speed（米/秒），弧长 s = speed * t，几何位置与速度无关，
 * 但同一个几何点对应的时间随速度变化，所以实际覆盖段会跟着速度变。
 */
export function scheduleToArc(windows: TimeWindow[], speed: number, total: number): Interval[] {
  const out: Interval[] = [];
  for (const w of windows) {
    const a = Math.max(0, w.on) * speed;
    const b = Math.min(total, Math.max(0, w.off) * speed);
    if (b - a > EPS_S) out.push({ a, b });
  }
  return mergeS(out);
}

/** 弧长 s 对应的走位秒数。 */
export function timeAt(s: number, speed: number): number {
  return s / Math.max(speed, 1e-6);
}

/** 某只话筒在弧长 s 处是否处于工作时段。 */
export function micActiveAt(s: number, speed: number, windows: TimeWindow[]): boolean {
  const t = timeAt(s, speed);
  return windows.some((w) => t >= w.on - 1e-9 && t <= w.off + 1e-9);
}

/** 几何覆盖 ∩ 工作时段，得到沿路线的实际覆盖区间。 */
export function effectiveCoverage(
  path: Polyline,
  m: Mic,
  windows: TimeWindow[],
  speed: number,
): Interval[] {
  const total = pathLength(path);
  return intersectS(geometricCoverage(path, m), scheduleToArc(windows, speed, total));
}

function pathLength(path: Polyline): number {
  let s = 0;
  for (let i = 0; i < path.points.length - 1; i++) s += dist(path.points[i], path.points[i + 1]);
  return s;
}

// ---- 路段分类 ----

export type SegmentKind = 'none' | 'one' | 'both';

export interface RouteSegment {
  kind: SegmentKind;
  iv: Interval;
  /** kind=one/both 时实际参与覆盖的话筒 id。 */
  micIds: string[];
}

/** 按实际覆盖（含排班）把整条路线切成 none / one / both 三类连续段。 */
export function classifyRoute(
  total: number,
  cov1: Interval[],
  cov2: Interval[],
): RouteSegment[] {
  const both = intersectS(cov1, cov2);
  const either = unionS(cov1, cov2);
  const cuts = new Set<number>([0, total]);
  for (const iv of [...either, ...both]) {
    cuts.add(iv.a);
    cuts.add(iv.b);
  }
  const sorted = [...cuts].sort((a, b) => a - b);
  const raw: RouteSegment[] = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (b - a <= EPS_S) continue;
    const mid = (a + b) / 2;
    const in1 = pointInIntervals(mid, cov1);
    const in2 = pointInIntervals(mid, cov2);
    const kind: SegmentKind = in1 && in2 ? 'both' : in1 || in2 ? 'one' : 'none';
    const micIds: string[] = [];
    if (in1) micIds.push('m1');
    if (in2) micIds.push('m2');
    raw.push({ kind, iv: { a, b }, micIds });
  }
  // 相切点（圆弧/角度边界正好过拐点）两侧的浮点误差可能造出亚毫米级假段，
  // 把小于 TINY_SEG 的段并入相邻段；真实的厘米级缺口比它大两个数量级，不会被吞掉。
  const segs: RouteSegment[] = [];
  for (const seg of raw) {
    if (segs.length && seg.iv.b - seg.iv.a < TINY_SEG) {
      segs[segs.length - 1].iv.b = seg.iv.b;
      continue;
    }
    if (segs.length && segs[segs.length - 1].iv.b - segs[segs.length - 1].iv.a < TINY_SEG) {
      const tiny = segs.pop()!;
      seg.iv.a = tiny.iv.a;
    }
    segs.push(seg);
  }
  return segs;
}

// ---- 缺口成因 ----

export interface MicFactor {
  micId: string;
  micName: string;
  active: boolean;
  /** 该点到话筒的距离与角度差（未工作时也给出几何数据作参考）。 */
  distance: number;
  range: number;
  angleDiff: number;
  halfAngle: number;
  reasons: string[];
}

export interface GapDiagnosis {
  s: number;
  t: number;
  point: Vec2;
  factors: MicFactor[];
}

/** 对缺口（或任意弧长位置）逐只话筒给出听不到的具体因素与数值余量。 */
export function diagnose(
  path: Polyline,
  s: number,
  mics: Mic[],
  windowsById: Record<string, TimeWindow[]>,
  speed: number,
): GapDiagnosis {
  const p = pointAt(path, s);
  const t = timeAt(s, speed);
  const factors = mics.map((m) => {
    const d = sub(p, m.pos);
    const distance = len(d);
    const bearing = distance < 1e-12 ? m.heading : Math.atan2(d.y, d.x) / DEG;
    const ad = Math.abs(angleDiff(bearing, m.heading));
    const wins = windowsById[m.id] ?? [];
    const active = micActiveAt(s, speed, wins);
    const reasons: string[] = [];
    if (!active) {
      const winText = wins.length
        ? wins.map((w) => `${w.on}s–${w.off}s`).join('、')
        : '无工作窗口';
      reasons.push(`该话筒此时关机：走位到这里是第 ${t.toFixed(2)}s，工作窗口为 ${winText}`);
    }
    if (distance > m.range + 1e-9) {
      reasons.push(`超出最远距离：距离 ${distance.toFixed(2)}m > 拾音半径 ${m.range.toFixed(2)}m（差 ${(distance - m.range).toFixed(2)}m）`);
    }
    if (ad > m.halfAngle + 1e-9) {
      reasons.push(`偏离扇区方向：角度差 ${ad.toFixed(1)}° > 半开角 ${m.halfAngle.toFixed(1)}°（差 ${(ad - m.halfAngle).toFixed(1)}°）`);
    }
    if (active && reasons.length === 0) {
      reasons.push('该话筒在此处实际可覆盖（请检查区间计算）');
    }
    return {
      micId: m.id,
      micName: m.name,
      active,
      distance,
      range: m.range,
      angleDiff: ad,
      halfAngle: m.halfAngle,
      reasons,
    };
  });
  return { s, t, point: p, factors };
}
