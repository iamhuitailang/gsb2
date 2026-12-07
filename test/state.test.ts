import { test } from 'node:test';
import assert from 'node:assert/strict';
import { straightPath } from '../src/geometry/collision.ts';
import { fullCollisionTable, recheckPairs } from '../src/geometry/collision.ts';
import { CELL } from '../src/geometry/constants.ts';
import { sweep } from '../src/geometry/sweep.ts';
import { addBlankSymbol, defaultState, exportJSON, importJSON } from '../src/state.ts';
import { builtinSymbols, makeUserSymbol } from '../src/symbols.ts';
import type { ProbeConfig } from '../src/types.ts';

const probe: ProbeConfig = { width: 2, speed: 20, viewAngleDeg: 0, step: 0.4, collisionTol: 0.4 };
const opts = { probe, testDirsDeg: [0, 90], linesPerDir: 3 };

test('默认状态包含九份内置图样,其中角落差一格的一对为 4×4', () => {
  const st = defaultState();
  assert.equal(st.symbols.length, 9);
  const full = st.symbols.find((s) => s.id === 'builtin-corner-full')!;
  const miss = st.symbols.find((s) => s.id === 'builtin-corner-missing')!;
  assert.equal(full.size, 4);
  assert.equal(miss.size, 4);
  let diffs = 0;
  for (let i = 0; i < full.cells.length; i++) if (full.cells[i] !== miss.cells[i]) diffs++;
  assert.equal(diffs, 1, '两份图样应只相差一格');
  assert.equal(miss.cells[0], 'blank');
});

test('工程 JSON 导出再导入,图样与触针参数完整往返', () => {
  const st = addBlankSymbol(defaultState(), 3);
  st.probe.width = 33;
  st.lastPath = [
    { x: 0, y: 0 },
    { x: 40, y: 40 },
  ];
  const back = importJSON(exportJSON(st));
  assert.equal(back.symbols.length, st.symbols.length);
  assert.equal(back.probe.width, 33);
  assert.deepEqual(back.lastPath, st.lastPath);
});

test('编辑用户图样后,增量复核与整张表全量重算的结论完全一致', () => {
  const u = makeUserSymbol(3, '集成测试图样');
  u.cells[4] = 'bump';
  const symbols = [...builtinSymbols(), u];
  const table = fullCollisionTable(symbols, opts);

  const edited = symbols.map((s) => (s.id === u.id ? { ...s, cells: s.cells.map((k, i) => (i === 2 ? 'groove' : k)) } : s));
  const incremental = recheckPairs(edited, table, u.id, opts);
  const fullFresh = fullCollisionTable(edited, opts);

  const key = (p: (typeof table)[number]) => `${p.aId}|${p.bId}`;
  const incMap = new Map(incremental.map((p) => [key(p), p]));
  assert.equal(incMap.size, fullFresh.length);
  for (const p of fullFresh) {
    const q = incMap.get(key(p));
    assert.ok(q, `缺少图样对 ${key(p)}`);
    assert.equal(q!.collide, p.collide);
    assert.equal(q!.aRotationDeg, p.aRotationDeg);
    assert.equal(q!.separatingDirDeg, p.separatingDirDeg);
    assert.ok(Math.abs(q!.maxDiff - p.maxDiff) < 1e-12);
  }
});

test('导出用示例方向线确实压过缺角所在的顶排/左列(两方向偏移符号不同)', () => {
  const miss = builtinSymbols().find((s) => s.id === 'builtin-corner-missing')!;
  // 0° 法线朝下,偏移 -16 使线落在第 0 行;90° 法线朝左,偏移 +16 才落在第 0 列
  const horizontal = straightPath(4, 0, -16);
  const r = sweep(miss, horizontal, { ...probe, width: 2 });
  assert.ok(new Set(r.touched.map((t) => t.row)).has(0), '横向示例线应经过第 0 行(缺角行)');

  const vertical = straightPath(4, 90, 16);
  const rv = sweep(miss, vertical, { ...probe, width: 2 });
  assert.ok(new Set(rv.touched.map((t) => t.col)).has(0), '纵向示例线应经过第 0 列(缺角列)');
  // 两条线都必须真正读到缺角格(0,0)
  assert.ok(r.touched.some((t) => t.row === 0 && t.col === 0));
  assert.ok(rv.touched.some((t) => t.row === 0 && t.col === 0));
});

test('回放参数:速度只改时间标注不改几何,视角不参与几何', () => {
  const sym = builtinSymbols()[0];
  const path = straightPath(3, 45, 0);
  const fast = sweep(sym, path, probe);
  const slow = sweep(sym, path, { ...probe, speed: probe.speed / 2 });
  assert.deepEqual(fast.profile, slow.profile);
  assert.ok(Math.abs(slow.duration - fast.duration * 2) < 1e-9);
  const tilted = sweep(sym, path, { ...probe, viewAngleDeg: 55 });
  assert.deepEqual(tilted.profile, fast.profile);
  void CELL;
});
