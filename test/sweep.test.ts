import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CELL } from '../src/geometry/constants.ts';
import { sweep } from '../src/geometry/sweep.ts';
import type { DragPath, MarkKind, ProbeConfig, Symbol } from '../src/types.ts';

const probe = (width = 2): ProbeConfig => ({
  width,
  speed: 10,
  viewAngleDeg: 0,
  step: 0.4,
  collisionTol: 0.4,
});

function sym(cells: MarkKind[], size = 3): Symbol {
  return { id: 's', name: 't', size, cells, builtin: true };
}

const blank3 = (): MarkKind[] => new Array(9).fill('blank');

test('沿水平方向拖过,按先后给出触及格子与时刻', () => {
  const cells = blank3();
  cells[1 * 3 + 1] = 'bump';
  const path: DragPath = [
    { x: -5, y: 1.5 * CELL },
    { x: 3.5 * CELL, y: 1.5 * CELL },
  ];
  const r = sweep(sym(cells), path, probe());
  const cols = r.touched.map((t) => t.col);
  assert.deepEqual(cols, [0, 1, 2]);
  // 时刻单调不减
  for (let i = 1; i < r.touched.length; i++) assert.ok(r.touched[i].t0 >= r.touched[i - 1].t0);
  const bump = r.touched.find((t) => t.row === 1 && t.col === 1)!;
  assert.equal(bump.level, 'cross');
  assert.equal(bump.kind, 'bump');
});

test('擦着格边走只记 graze,真正进入凸点特征区才记 cross', () => {
  const cells = blank3();
  cells[1 * 3 + 1] = 'bump';
  // 中心线压在第 1、2 行的分界 y=20 上:触及两格整格,但不进任何内缩特征区
  const edge: DragPath = [
    { x: -5, y: 2 * CELL },
    { x: 3.5 * CELL, y: 2 * CELL },
  ];
  const r = sweep(sym(cells), edge, probe());
  const onLine = r.touched.filter((t) => [1, 2].includes(t.row));
  assert.ok(onLine.length >= 1);
  for (const t of onLine) assert.equal(t.level, 'graze');

  // 同一条线平移进凸点中心 => cross
  const through: DragPath = [
    { x: -5, y: 1.5 * CELL },
    { x: 3.5 * CELL, y: 1.5 * CELL },
  ];
  const r2 = sweep(sym(cells), through, probe());
  assert.equal(r2.touched.find((t) => t.row === 1 && t.col === 1)!.level, 'cross');
});

test('空格被压过记 graze(平面接触),不会报成 cross', () => {
  const r = sweep(sym(blank3()), [
    { x: -5, y: 1.5 * CELL },
    { x: 3.5 * CELL, y: 1.5 * CELL },
  ], probe());
  assert.ok(r.touched.every((t) => t.level === 'graze'));
});

test('剖面高度:凸点为正、沟槽为负、平面为 0', () => {
  const cells = blank3();
  cells[1 * 3 + 1] = 'bump';
  cells[1 * 3 + 2] = 'groove';
  const r = sweep(sym(cells), [
    { x: -5, y: 1.5 * CELL },
    { x: 3.5 * CELL, y: 1.5 * CELL },
  ], probe(1));
  const hs = r.profile.map((p) => p.h);
  assert.ok(Math.max(...hs) > 1.5, '应读到凸点高度');
  assert.ok(Math.min(...hs) < -1.5, '应读到沟槽深度');
  assert.ok(hs[0] === 0 && hs.at(-1) === 0, '画板外按平面处理');
});

test('两条窄沟并在一起:细触针能读出两个下凹,宽触针把它们读成一条宽下凹(同尺可比)', () => {
  const cells = blank3();
  cells[1 * 3 + 0] = 'groove';
  cells[1 * 3 + 1] = 'groove';
  const path: DragPath = [
    { x: -5, y: 1.5 * CELL },
    { x: 3.5 * CELL, y: 1.5 * CELL },
  ];
  const thin = sweep(sym(cells), path, { ...probe(2), step: 0.25 });
  const wide = sweep(sym(cells), path, { ...probe(14), step: 0.25 });

  // 同一把尺上比较两种触针:
  // 细触针能读到完整槽深(-2),且在格界缝隙(14..16)回升到平面 => 分得出两条沟
  const inGap = (s: number) => s >= CELL * 1.4 && s <= CELL * 1.6;
  const thinGap = thin.profile.filter((p) => inGap(p.s));
  assert.ok(thinGap.length > 0 && thinGap.every((p) => p.h > -0.05), '细触针在格界缝隙应回升到平面');
  const thinDeep = thin.profile.filter((p) => p.h <= -1.5);
  assert.ok(thinDeep.some((p) => p.s < CELL) && thinDeep.some((p) => p.s > CELL), '细触针应在缝隙两侧各读到一段满深沟槽');

  // 宽触针:深度被摊浅,读不到任何满深样本(两条沟并成一条宽下凹);
  // 但平均高度仍为负——读得出「这里是沟」,读不出「这里有两条沟」
  const wideOverGrooves = wide.profile.filter((p) => p.s > CELL * 0.6 && p.s < CELL * 2.4);
  assert.equal(wideOverGrooves.filter((p) => p.h <= -1.5).length, 0, '宽触针应读不到满深沟槽');
  assert.ok(wideOverGrooves.some((p) => p.h < -0.5), '宽触针仍应读到明显下凹');
});

test('任意方向斜线也能给出触及序列(45° 穿过对角格)', () => {
  const cells = blank3();
  cells[0] = 'bump';
  cells[4] = 'bump';
  cells[8] = 'bump';
  const r = sweep(sym(cells), [
    { x: -5, y: -5 },
    { x: 3.5 * CELL, y: 3.5 * CELL },
  ], probe(1));
  const crosses = r.touched.filter((t) => t.level === 'cross').map((t) => `${t.row},${t.col}`);
  assert.deepEqual(crosses, ['0,0', '1,1', '2,2']);
});
