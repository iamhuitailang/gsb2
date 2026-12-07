/**
 * 标定脚本:找一组触针宽度/容差,使 corner-full 与 corner-missing
 * 在宽触针下读不出差别、细触针下能分辨。仅用于开发期定参,可重复运行。
 */
import { straightPath, parallelPaths } from '../src/geometry/collision.ts';
import { sweep } from '../src/geometry/sweep.ts';
import { builtinSymbols } from '../src/symbols.ts';
import type { ProbeConfig, Symbol, DragPath } from '../src/types.ts';

function probe(width: number, tol: number): ProbeConfig {
  return { width, speed: 20, viewAngleDeg: 0, step: 0.4, collisionTol: tol };
}

function maxDiff(a: Symbol, b: Symbol, dirs: number[], p: ProbeConfig, lines: number): number {
  let worst = 0;
  for (const d of dirs) {
    for (const path of parallelPaths(a.size, d, lines)) {
      const ra = sweep(a, path, p);
      const rb = sweep(b, path, p);
      const n = Math.min(ra.profile.length, rb.profile.length);
      for (let i = 0; i < n; i++) worst = Math.max(worst, Math.abs(ra.profile[i].h - rb.profile[i].h));
    }
  }
  return worst;
}

const syms = builtinSymbols();
const full = syms.find((s) => s.id === 'builtin-corner-full')!;
const miss = syms.find((s) => s.id === 'builtin-corner-missing')!;

const dirSets: Record<string, number[]> = {
  正交: [0, 90],
  含对角: [0, 45, 90, 135],
};

for (const [name, dirs] of Object.entries(dirSets)) {
  console.log(`\n== 方向集:${name} ${dirs.join('/')}° ==`);
  for (const w of [2, 4, 8, 12, 16, 20, 24, 28, 32, 40]) {
    const d = maxDiff(full, miss, dirs, probe(w, 0.4), 5);
    console.log(`宽度 ${String(w).padStart(2)}  最大剖面差 ${d.toFixed(3)}`);
  }
}

// 单条 0° 水平线(沿缺角所在顶排)上的逐站对比
console.log('\n== 0° 沿顶排水平线上,细/宽触针剖面对比(每 4 站打印) ==');
const path: DragPath = straightPath(4, 0, -40 / 2 + 5);
for (const w of [2, 28, 40]) {
  const ra = sweep(full, path, probe(w, 0.4));
  const rb = sweep(miss, path, probe(w, 0.4));
  console.log(`-- 宽度 ${w}`);
  for (let i = 0; i < ra.profile.length; i += 4) {
    console.log(
      `s=${ra.profile[i].s.toFixed(1).padStart(5)}  满=${ra.profile[i].h.toFixed(2).padStart(6)}  缺角=${rb.profile[i].h.toFixed(2).padStart(6)}  差=${(ra.profile[i].h - rb.profile[i].h).toFixed(2)}`,
    );
  }
}
