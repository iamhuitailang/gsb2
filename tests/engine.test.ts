import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  applyEvents,
  compareSnapshots,
  initialPieces,
  takeSnapshot,
  temperatureProfile,
} from '../src/demo/engine.ts';
import { presetConflict, presetSample, presetSplice } from '../src/demo/presets.ts';
import type { ThermalEvent } from '../src/demo/types.ts';

const approx = (actual: number, expected: number, eps = 1e-9) =>
  assert.ok(Math.abs(actual - expected) < eps, `expected ${expected}, got ${actual}`);

test('初始条：每段一截，原长、编号与材料坐标正确', () => {
  const pieces = initialPieces(presetSample.segments);
  assert.equal(pieces.length, 2);
  assert.equal(pieces[0].segmentId, 'A');
  assert.equal(pieces[0].u0, 0);
  assert.equal(pieces[1].u0, 10);
  assert.equal(pieces[0].length, 10);
  assert.equal(pieces[1].length, 10);
});

test('验收小样：A 伸到 12、B 缩到 9，固定中点后总长 21', () => {
  const snap = takeSnapshot('run', presetSample.segments, presetSample.events, presetSample.clamps);
  approx(snap.totalLength, 21);
  approx(snap.totalOriginal, 20);
  const a = snap.pieces.find((p) => p.segmentId === 'A')!;
  const b = snap.pieces.find((p) => p.segmentId === 'B')!;
  approx(a.length, 12);
  approx(b.length, 9);

  // 中点 u=10 钉在 x=10：A 占据 [−2, 10]，B 占据 [10, 19]，各自朝外伸缩
  const placedA = snap.layout.placed.find((p) => p.segmentId === 'A')!;
  const placedB = snap.layout.placed.find((p) => p.segmentId === 'B')!;
  approx(placedA.x0, -2);
  approx(placedA.x1, 10);
  approx(placedB.x0, 10);
  approx(placedB.x1, 19);
  assert.equal(snap.layout.conflicts.length, 0);
});

test('双夹点：中间要求长度超过间距，给出 overflow 冲突与逐段明细', () => {
  const snap = takeSnapshot('run', presetConflict.segments, presetConflict.events, presetConflict.clamps);
  assert.equal(snap.layout.conflicts.length, 1);
  const conflict = snap.layout.conflicts[0];
  assert.equal(conflict.kind, 'overflow');
  approx(conflict.available, 8);
  // u=8…12 这 4 个原始单位先 +15% 再 +10%；u=12…16 这 4 个只 +10%
  approx(conflict.required, 4 * 1.15 * 1.1 + 4 * 1.1);
  approx(conflict.gap, conflict.required - conflict.available);
  approx(conflict.gap, 1.46);
});

test('双夹点：要求长度不足时报告 slack 空隙', () => {
  // B 段缩到 9（u=10…20）。夹点钉在 10 与 20，间距 10，中区只要求 9 → 留 1 个单位空隙
  const clamps = [
    { id: 'c1', label: 'c1', enabled: true, u: 10 },
    { id: 'c2', label: 'c2', enabled: true, u: 20 },
  ];
  const snap = takeSnapshot('run', presetSample.segments, presetSample.events, clamps);
  assert.equal(snap.layout.conflicts.length, 1);
  assert.equal(snap.layout.conflicts[0].kind, 'slack');
  approx(snap.layout.conflicts[0].available, 10);
  approx(snap.layout.conflicts[0].required, 9);
  approx(snap.layout.conflicts[0].gap, -1);
});

test('absolute 事件与 strain 交叠：换序后账面结果不同（顺序确实生效）', () => {
  // 两个事件覆盖同一材料区间 [0,10)（A 段）：一个应变、一个绝对伸缩
  const events1: ThermalEvent[] = [
    { id: 's', label: 'strain', enabled: true, range: [0, 10], kind: 'strain', strain: 0.25, deltaT: 50 },
    { id: 'd', label: 'abs', enabled: true, range: [0, 10], kind: 'absolute', delta: 2, deltaT: 10 },
  ];
  const events2 = [...events1].reverse();
  const len1 = takeSnapshot('a', presetSample.segments, events1, []).totalLength;
  const len2 = takeSnapshot('b', presetSample.segments, events2, []).totalLength;
  // 先应变：10*1.25 再摊 +2 → 覆盖段 14.5；先摊派：10+2 再 *1.25 → 15；B 段始终 10
  approx(len1, 14.5 + 10);
  approx(len2, 15 + 10);
  assert.ok(Math.abs(len1 - len2) > 1e-9);
});

test('撤回中间一次事件后重算：每截仍凭材料坐标认回旧编号与起点', () => {
  const base = applyEvents(initialPieces(presetSplice.segments), presetSplice.events);
  const withdrawn = presetSplice.events.filter((e) => e.id !== 'e2');
  const after = applyEvents(initialPieces(presetSplice.segments), withdrawn);

  // 撤回后任何截都不再带 E2 履历，但旧编号、段内起点、材料坐标仍然完整
  for (const p of after) {
    assert.ok(['A', 'B', 'C'].includes(p.segmentId));
    assert.ok(p.segU0 >= 0 && p.segU1 > p.segU0);
    assert.ok(!p.events.includes('e2'));
  }
  // 同一材料坐标 u=10 附近，两种跑法身份一致（都是 B），且坐标区间对得上
  const at10 = (pieces: typeof after) => pieces.find((p) => p.u0 <= 10 && p.u1 > 10)!;
  assert.equal(at10(base).segmentId, 'B');
  assert.equal(at10(after).segmentId, 'B');
  approx(at10(base).u0, at10(after).u0);
  // 撤回 E2 后，u=14…16 这截只剩 E3 的绝对摊派（无应变事件），应变归零；
  // 含 E2 时该截应变 0.10（E1 在 u=12 已结束，只有 E2 的 +10%）
  const tail = after.find((p) => Math.abs(p.u0 - 14) < 1e-9 && Math.abs(p.u1 - 16) < 1e-9)!;
  const baseTail = base.find((p) => Math.abs(p.u0 - 14) < 1e-9 && Math.abs(p.u1 - 16) < 1e-9)!;
  approx(tail.strain, 0);
  approx(baseTail.strain, 0.1);
  assert.deepEqual(tail.events, []);
  assert.deepEqual(baseTail.events, ['e2']);
});

test('两次演示快照按材料坐标对齐比较，delta 与总长差一致', () => {
  const snapA = takeSnapshot('A', presetSplice.segments, presetSplice.events, presetSplice.clamps);
  const withdrawn = presetSplice.events.map((e) =>
    e.id === 'e2' ? { ...e, enabled: false } : e,
  );
  const snapB = takeSnapshot('B', presetSplice.segments, withdrawn, presetSplice.clamps);
  const rows = compareSnapshots(snapA, snapB);
  const sumA = rows.reduce((s, r) => s + r.lengthA, 0);
  const sumB = rows.reduce((s, r) => s + r.lengthB, 0);
  approx(sumA, snapA.totalLength);
  approx(sumB, snapB.totalLength);
  approx(rows.reduce((s, r) => s + r.delta, 0), snapB.totalLength - snapA.totalLength);
  // 每格两边身份相同（同材料坐标 → 同原始段）
  for (const r of rows) assert.equal(r.identityA, r.identityB);
});

test('温变折线：在事件边界与批次拼接处产生台阶/断开', () => {
  const profile = temperatureProfile(presetSplice.segments, presetSplice.events);
  const uAt8 = profile.find((p) => Math.abs(p.u - 8) < 1e-9)!;
  const uAt12 = profile.find((p) => Math.abs(p.u - 12) < 1e-9)!;
  // u=8 处 E1/E2/E3 三事件交叠（80+45+20=145）；u=12 处 E1 已结束，只剩 E2+E3（45+20=65）
  approx(uAt8.dT, 145);
  approx(uAt12.dT, 65);
  assert.ok(profile.length >= 5);
});
