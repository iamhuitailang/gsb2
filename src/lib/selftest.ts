// 启动自检：用解析结果与稠密网格点采样互验，并覆盖几个易错情形
// （跨 0° 扇区、厘米级缺口、扇区边界只经过拐点、排班/速度耦合）。

import { DEG, Mic, Polyline, pointInSector, v } from './geometry';
import {
  EPS_S,
  TimeWindow,
  classifyRoute,
  effectiveCoverage,
  gapsOf,
  geometricCoverage,
  pointInIntervals,
  scheduleToArc,
} from './coverage';
import { arcVertexScenario } from '../scenarios';

export interface TestResult {
  name: string;
  pass: boolean;
  detail: string;
}

function expect(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg);
}

/** 稠密采样点与解析区间互验（采样只用于测试，产品逻辑不依赖它）。 */
function verifyAgainstSamples(path: Polyline, m: Mic): void {
  const pts = path.points;
  let total = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const segL = Math.hypot(p1.x - p0.x, p1.y - p0.y);
    const iv = geometricCoverage(path, m);
    const N = 4000;
    for (let k = 0; k <= N; k++) {
      const t = k / N;
      const s = total + t * segL;
      const p = { x: p0.x + (p1.x - p0.x) * t, y: p0.y + (p1.y - p0.y) * t };
      const inSector = pointInSector(p, m);
      const inIv = pointInIntervals(s, iv);
      if (inSector !== inIv) {
        throw new Error(`s=${s.toFixed(3)} 采样=${inSector} 解析区间=${inIv}`);
      }
    }
    total += segL;
  }
}

export function runSelfTests(): TestResult[] {
  const results: TestResult[] = [];
  const record = (name: string, fn: () => string) => {
    try {
      results.push({ name, pass: true, detail: fn() });
    } catch (e) {
      results.push({ name, pass: false, detail: (e as Error).message });
    }
  };

  // 1. 基础跨零扇区：heading=350°、半开角 45°，覆盖 305°–35°
  record('跨 0° 扇区判定', () => {
    const m: Mic = {
      id: 't', name: 'T', color: '#000', pos: v(0, 0), heading: 350, halfAngle: 45, range: 10,
    };
    expect(pointInSector(v(9, 1), m), '方位角约 6° 应在跨零扇区内');
    expect(pointInSector(v(9, -1.6), m), '方位角约 -10° 应在扇区内');
    expect(!pointInSector(v(-1, 9), m), '方位角 96° 不应在扇区内');
    expect(!pointInSector(v(5, -8), m), '方位角约 -58° 不应在扇区内');
    return '350°±45° 正确覆盖 305°–35°';
  });

  // 2. 厘米级缺口必须被解析出来，不被吞掉
  record('极短缺口（2cm）不丢失', () => {
    // 沿 x 轴从 0 到 10 放两个距离圆，中间只留 0.02m 缺口
    const path: Polyline = { points: [v(0, 0), v(10, 0)] };
    const m1: Mic = { id: 'a', name: 'A', color: '#000', pos: v(0, 0), heading: 0, halfAngle: 30, range: 4.99 };
    const m2: Mic = { id: 'b', name: 'B', color: '#000', pos: v(10, 0), heading: 180, halfAngle: 30, range: 4.99 };
    const c1 = geometricCoverage(path, m1);
    const c2 = geometricCoverage(path, m2);
    const gaps = gapsOf([...c1, ...c2], 10);
    expect(gaps.length === 1, `应恰好 1 个缺口，实际 ${gaps.length}`);
    const w = gaps[0].b - gaps[0].a;
    expect(Math.abs(w - 0.02) < 1e-6, `缺口宽度应为 0.02m，实际 ${w.toFixed(4)}m`);
    return `缺口 ${(w * 100).toFixed(1)}cm 被完整保留`;
  });

  // 3. 跨零扇区沿折线的区间与 4000 点采样逐点一致
  record('跨零扇区覆盖区间 vs 稠密采样', () => {
    const path: Polyline = {
      points: [v(-6, -4), v(6, -4), v(6, 4), v(-6, 4)],
    };
    const m: Mic = { id: 't', name: 'T', color: '#000', pos: v(0, 0), heading: 350, halfAngle: 45, range: 8 };
    verifyAgainstSamples(path, m);
    return '折线 12000 个采样点与解析区间全部一致';
  });

  // 4. 拐点相切：两固定圆弧都过拐点，两侧不能冒出虚假重叠
  record('圆弧过拐点不产生虚假重叠', () => {
    const sc = arcVertexScenario();
    const path = sc.path;
    const total = 12; // 水平边 7m + 竖直边 5m
    const [m1, m2] = sc.mics;
    const c1 = geometricCoverage(path, m1);
    const c2 = geometricCoverage(path, m2);
    const segs = classifyRoute(total, c1, c2);
    const totalBoth = segs
      .filter((s) => s.kind === 'both')
      .reduce((sum, s) => sum + (s.iv.b - s.iv.a), 0);
    expect(totalBoth <= EPS_S, `出现长度 ${totalBoth.toExponential(2)}m 的虚假重叠段`);
    // 各管一条边：A 覆盖水平边 [0,7]，B 覆盖竖直边 [7,12]
    const in1 = (s: number) => pointInIntervals(s, c1);
    const in2 = (s: number) => pointInIntervals(s, c2);
    expect(in1(1) && in1(6.99) && !in2(1), '水平边应只被 A 覆盖');
    expect(in2(7.5) && in2(11.9) && !in1(7.5), '竖直边应只被 B 覆盖');
    // 拐点附近任意一侧都不允许抖动出重叠
    for (const ds of [-0.05, -0.01, 0.01, 0.05]) {
      const s = 7 + ds;
      expect(!(in1(s) && in2(s)), `拐点附近 s=${s} 出现重叠`);
    }
    // 拐点本身可同时在两边界上（零长度接触），但不能产生正长度区间
    return '两扇区仅在拐点单点接触，重叠总长度为 0';
  });

  // 5. 排班与速度：几何位置不变，速度变化后实际覆盖段随时间窗口移动
  record('改速度不改几何、实际覆盖随时间变', () => {
    const path: Polyline = { points: [v(0, 0), v(10, 0)] };
    const m: Mic = { id: 'a', name: 'A', color: '#000', pos: v(0, 0), heading: 0, halfAngle: 60, range: 10 };
    const wins: TimeWindow[] = [{ on: 2, off: 5 }];
    const slow = effectiveCoverage(path, m, wins, 1); // 弧长 2–5
    const fast = effectiveCoverage(path, m, wins, 2); // 弧长 4–10
    expect(slow.length === 1 && Math.abs(slow[0].a - 2) < 1e-9 && Math.abs(slow[0].b - 5) < 1e-9, '1m/s 时覆盖弧长应为 2–5m');
    expect(fast.length === 1 && Math.abs(fast[0].a - 4) < 1e-9 && Math.abs(fast[0].b - 10) < 1e-9, '2m/s 时覆盖弧长应为 4–10m');
    // 几何覆盖完全不变
    const geo = geometricCoverage(path, m);
    expect(geo.length === 1 && geo[0].a === 0 && Math.abs(geo[0].b - 10) < 1e-9, '几何覆盖不应受速度影响');
    return '1m/s→2–5m，2m/s→4–10m，几何区间保持 0–10m';
  });

  // 6. 关机窗口外一定不覆盖，窗口内恢复
  record('部分时段工作的话筒', () => {
    const path: Polyline = { points: [v(0, 0), v(10, 0)] };
    const m: Mic = { id: 'a', name: 'A', color: '#000', pos: v(0, 0), heading: 0, halfAngle: 60, range: 10 };
    const wins: TimeWindow[] = [{ on: 3, off: 7 }];
    const eff = intersect(effectiveCoverage(path, m, wins, 1), 10);
    expect(Math.abs(eff.a - 3) < 1e-9 && Math.abs(eff.b - 7) < 1e-9, '实际覆盖应等于工作窗口对应的弧长');
    const arc = scheduleToArc(wins, 1, 10);
    expect(arc.length === 1 && Math.abs(arc[0].a - 3) < 1e-9, '排班换算弧长错误');
    return '实际覆盖严格限制在 3s–7s 对应的 3m–7m';
  });

  // 7. 求根数值质量：覆盖区间端点处的距离/角度残差足够小
  record('边界求根残差', () => {
    const path: Polyline = { points: [v(-8, 3), v(8, -2)] };
    const m: Mic = { id: 'a', name: 'A', color: '#000', pos: v(0, 0), heading: 10, halfAngle: 40, range: 7 };
    const iv = geometricCoverage(path, m);
    expect(iv.length > 0, '应存在覆盖区间');
    for (const g of iv) {
      for (const s of [g.a, g.b]) {
        const p = sampleAt(path, s);
        const d = Math.hypot(p.x - m.pos.x, p.y - m.pos.y);
        const bear = Math.atan2(p.y - m.pos.y, p.x - m.pos.x) / DEG;
        let diff = (bear - m.heading) % 360;
        if (diff > 180) diff -= 360;
        if (diff <= -180) diff += 360;
        const onRange = Math.abs(d - m.range) < 1e-6;
        const onAngle = Math.abs(Math.abs(diff) - m.halfAngle) < 1e-6;
        expect(onRange || onAngle, `端点 s=${s.toFixed(3)} 既不在距离圆也不在角度边界上`);
      }
    }
    return `区间端点全部落在距离圆或角度边界上（容差 1e-6）`;
  });

  return results;
}

function intersect(ivs: { a: number; b: number }[], total: number): { a: number; b: number } {
  const merged = ivs.length ? ivs : [{ a: 0, b: 0 }];
  return { a: merged[0].a, b: Math.min(total, merged[merged.length - 1].b) };
}

function sampleAt(path: Polyline, s: number): { x: number; y: number } {
  let rest = s;
  for (let i = 0; i < path.points.length - 1; i++) {
    const p0 = path.points[i];
    const p1 = path.points[i + 1];
    const l = Math.hypot(p1.x - p0.x, p1.y - p0.y);
    if (rest <= l) {
      const t = rest / l;
      return { x: p0.x + (p1.x - p0.x) * t, y: p0.y + (p1.y - p0.y) * t };
    }
    rest -= l;
  }
  return path.points[path.points.length - 1];
}
