import { CELL } from './constants.ts';
import { ROTATIONS, rotateCells } from './rotate.ts';
import { sweep } from './sweep.ts';
import type { CollisionPair, DragPath, MarkKind, ProbeConfig, Symbol } from '../types.ts';

/**
 * 生成一条沿指定方向、跨过整个画板的直触线路径。
 * 方向角按数学约定:0° 指向 +x(向右),90° 指向 +y(向下,屏幕坐标)。
 * 取一条偏移使直线穿过画板中心附近,并留出触针宽度的余量。
 */
export function straightPath(size: number, dirDeg: number, offset = 0): DragPath {
  const n = size * CELL;
  const a = (dirDeg * Math.PI) / 180;
  const dx = Math.cos(a);
  const dy = Math.sin(a);
  // 垂直方向
  const nx = -dy;
  const ny = dx;
  const cx = n / 2 + nx * offset;
  const cy = n / 2 + ny * offset;
  const reach = n * 1.5;
  return [
    { x: cx - dx * reach, y: cy - dy * reach },
    { x: cx + dx * reach, y: cy + dy * reach },
  ];
}

/** 一组横跨画板的平行触线,覆盖不同横向偏移,避免只测一条线漏掉局部记号 */
export function parallelPaths(size: number, dirDeg: number, lines: number): DragPath[] {
  const n = size * CELL;
  const span = n / 2 - CELL * 0.4;
  if (lines <= 1) return [straightPath(size, dirDeg, 0)];
  const out: DragPath[] = [];
  for (let i = 0; i < lines; i++) {
    const off = -span + (2 * span * i) / (lines - 1);
    out.push(straightPath(size, dirDeg, off));
  }
  return out;
}

function profileSignature(cells: MarkKind[], size: number, path: DragPath, probe: ProbeConfig): number[] {
  const r = sweep({ cells, size }, path, probe);
  // 按弧长重采样到固定桶数,使不同图样的剖面可逐点比较
  const buckets = 48;
  if (r.profile.length === 0) return new Array(buckets).fill(0);
  const L = r.profile[r.profile.length - 1].s || 1;
  const sig = new Array<number>(buckets).fill(0);
  for (let i = 0; i < buckets; i++) {
    const target = (L * (i + 0.5)) / buckets;
    const hit = r.profile.reduce((best, q) =>
      Math.abs(q.s - target) < Math.abs(best.s - target) ? q : best,
    );
    sig[i] = hit.h;
  }
  return sig;
}

function maxProfileDiff(a: number[], b: number[]): number {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
}

export interface CollisionOptions {
  probe: ProbeConfig;
  testDirsDeg: number[];
  /** 每个方向取几条平行触线 */
  linesPerDir: number;
}

/**
 * 比较两个等尺寸图样在给定触针参数下是否「触感碰撞」。
 * 对 a 的每个 90° 整数倍旋转,在所有测试方向上比较剖面:
 *  - 所有方向最大高度差都 <= collisionTol => 该旋转下碰撞
 *  - 否则记录第一个能把它们分开的触线方向
 */
export function compareSymbols(a: Symbol, b: Symbol, opts: CollisionOptions): CollisionPair {
  const { probe, testDirsDeg, linesPerDir } = opts;
  let best: CollisionPair = {
    aId: a.id,
    bId: b.id,
    aRotationDeg: 0,
    collide: false,
    separatingDirDeg: null,
    maxDiff: Infinity,
  };

  for (const deg of ROTATIONS) {
    const rotated = rotateCells(a.cells, a.size, deg);
    let worst = 0;
    let sepDir: number | null = null;
    for (const dir of testDirsDeg) {
      const paths = parallelPaths(a.size, dir, linesPerDir);
      for (const path of paths) {
        const sa = profileSignature(rotated, a.size, path, probe);
        const sb = profileSignature(b.cells, b.size, path, probe);
        const d = maxProfileDiff(sa, sb);
        worst = Math.max(worst, d);
        if (d > probe.collisionTol && sepDir === null) sepDir = dir;
      }
    }
    if (worst < best.maxDiff) {
      best = {
        aId: a.id,
        bId: b.id,
        aRotationDeg: deg,
        collide: worst <= probe.collisionTol,
        separatingDirDeg: sepDir,
        maxDiff: worst,
      };
    }
  }
  return best;
}

/**
 * 全量碰撞表。返回所有无序图样对(只比较同尺寸)。
 * 结果按「先碰撞后可分、再按最大高度差」排序,碰撞对排在最前。
 */
export function fullCollisionTable(symbols: Symbol[], opts: CollisionOptions): CollisionPair[] {
  const pairs: CollisionPair[] = [];
  for (let i = 0; i < symbols.length; i++) {
    for (let j = i + 1; j < symbols.length; j++) {
      if (symbols[i].size !== symbols[j].size) continue;
      pairs.push(compareSymbols(symbols[i], symbols[j], opts));
    }
  }
  pairs.sort((p, q) => Number(q.collide) - Number(p.collide) || p.maxDiff - q.maxDiff);
  return pairs;
}

/**
 * 增量复核:只重新计算涉及指定图样 id 的图样对,其余对沿用缓存。
 * 编辑某个格后调用,避免整张碰撞表重算。
 */
export function recheckPairs(
  symbols: Symbol[],
  cached: CollisionPair[],
  touchedId: string,
  opts: CollisionOptions,
): CollisionPair[] {
  const byId = new Map(symbols.map((s) => [s.id, s]));
  const kept = cached.filter((p) => p.aId !== touchedId && p.bId !== touchedId);
  const target = byId.get(touchedId);
  if (!target) return kept;

  const fresh: CollisionPair[] = [];
  for (const other of symbols) {
    if (other.id === touchedId || other.size !== target.size) continue;
    // 无序对:id 小的放前面,保持与全量表一致
    const [a, b] = target.id < other.id ? [target, other] : [other, target];
    fresh.push(compareSymbols(a, b, opts));
  }
  const out = [...kept, ...fresh];
  out.sort((p, q) => Number(q.collide) - Number(p.collide) || p.maxDiff - q.maxDiff);
  return out;
}
