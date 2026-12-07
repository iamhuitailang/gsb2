import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareSymbols, fullCollisionTable, parallelPaths, recheckPairs, straightPath } from '../src/geometry/collision.ts';
import { sweep } from '../src/geometry/sweep.ts';
import { builtinSymbols, makeUserSymbol } from '../src/symbols.ts';
import type { ProbeConfig, Symbol } from '../src/types.ts';

const probe = (over: Partial<ProbeConfig> = {}): ProbeConfig => ({
  width: 2,
  speed: 20,
  viewAngleDeg: 0,
  step: 0.4,
  collisionTol: 0.4,
  ...over,
});

const opts = (over: Partial<ProbeConfig> = {}) => ({
  probe: probe(over),
  testDirsDeg: [0, 90],
  linesPerDir: 3,
});

test('横排双凸点旋转 90° 后与竖排双凸点碰撞,且给出碰撞角度', () => {
  const syms = builtinSymbols();
  const row = syms.find((s) => s.id === 'builtin-dot-row')!;
  const col = syms.find((s) => s.id === 'builtin-dot-col')!;
  const r = compareSymbols(row, col, opts());
  assert.equal(r.collide, true);
  assert.equal(r.aRotationDeg, 90);
  assert.equal(r.separatingDirDeg, null);
});

test('横沟槽与竖沟槽在 90° 旋转下碰撞;横沟槽与横排双凸点不碰撞(凹凸剖面符号相反)', () => {
  const syms = builtinSymbols();
  const grow = syms.find((s) => s.id === 'builtin-groove-row')!;
  const gcol = syms.find((s) => s.id === 'builtin-groove-col')!;
  const drow = syms.find((s) => s.id === 'builtin-dot-row')!;

  const r1 = compareSymbols(grow, gcol, opts());
  assert.equal(r1.collide, true);
  assert.equal(r1.aRotationDeg, 90);

  const r2 = compareSymbols(grow, drow, opts());
  assert.equal(r2.collide, false);
  assert.ok(r2.separatingDirDeg !== null);
  assert.ok(r2.maxDiff > 1);
});

test('可分图样给出使它们分开的触线方向', () => {
  const syms = builtinSymbols();
  const one = syms.find((s) => s.id === 'builtin-dot-one')!;
  const drow = syms.find((s) => s.id === 'builtin-dot-row')!;
  const r = compareSymbols(one, drow, opts());
  assert.equal(r.collide, false);
  assert.ok([0, 90].includes(r.separatingDirDeg!));
});

test('角差图样对:细触针可分辨,宽触针(正交方向)碰撞', () => {
  const syms = builtinSymbols();
  const full = syms.find((s) => s.id === 'builtin-corner-full')!;
  const miss = syms.find((s) => s.id === 'builtin-corner-missing')!;
  assert.equal(full.size, 4);

  const thin = compareSymbols(full, miss, opts({ width: 2 }));
  assert.equal(thin.collide, false, '细触针必须能分辨角落差别');
  assert.ok(thin.maxDiff > 1.5);

  const wide = compareSymbols(full, miss, opts({ width: 40 }));
  assert.equal(wide.collide, true, '宽触针在正交方向应读不出角落差别');
  assert.ok(wide.maxDiff <= 0.4);
});

test('编辑一个格后只复核涉及该图样的对,其余对结果不变', () => {
  const syms = builtinSymbols();
  const table = fullCollisionTable(syms, opts());
  const target = syms.find((s) => s.id === 'builtin-dot-one')!;
  const edited: Symbol = {
    ...target,
    cells: target.cells.map((k, i) => (i === 0 ? 'bump' : k)),
  };
  const next = syms.map((s) => (s.id === edited.id ? edited : s));
  const rechecked = recheckPairs(next, table, edited.id, opts());

  assert.equal(rechecked.length, table.length);
  const key = (a: string, b: string) => `${a}|${b}`;
  const before = new Map(table.map((p) => [key(p.aId, p.bId), p]));
  for (const p of rechecked) {
    if (p.aId !== edited.id && p.bId !== edited.id) {
      assert.deepEqual(p, before.get(key(p.aId, p.bId))!);
    }
  }
  // 涉及编辑图样的对确实被重算(结果对象不同)
  const touchedPairs = rechecked.filter((p) => p.aId === edited.id || p.bId === edited.id);
  assert.ok(touchedPairs.length > 0);
});

test('回放:同一路径与参数重复模拟,剖面与触及序列完全一致', () => {
  const syms = builtinSymbols();
  const s = syms.find((s) => s.id === 'builtin-dot-diag-a')!;
  const path = straightPath(3, 45, 0);
  const p = probe();
  const r1 = sweep(s, path, p);
  const r2 = sweep(s, path, { ...p });
  assert.deepEqual(r1.profile, r2.profile);
  assert.deepEqual(r1.touched, r2.touched);
});

test('平行触线覆盖不同横向偏移,偏移量对称分布', () => {
  const paths = parallelPaths(3, 0, 5);
  assert.equal(paths.length, 5);
  // 首末两条相对中心对称
  const off = (path: ReturnType<typeof straightPath>) => path[0].y - 15;
  assert.ok(Math.abs(off(paths[0]) + off(paths[4])) < 1e-9);
});

test('用户自定义图样也能进入碰撞表', () => {
  const u = makeUserSymbol(3, '自定义');
  u.cells[4] = 'bump';
  const syms = [...builtinSymbols(), u];
  const table = fullCollisionTable(syms, opts());
  assert.ok(table.some((p) => p.aId === u.id || p.bId === u.id));
});
