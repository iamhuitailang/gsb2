import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sampleVisemes, cutRange, compressBetween, previewClicks, boundaries,
  MIN_DURATION,
} from '../src/model.ts';
import type { Viseme } from '../src/model.ts';

const LOCK_A = 'v4'; // sa 1.6–2.0（锁定）
const LOCK_B = 'v8'; // wa 4.0–4.5（锁定）

test('固定样例：2–4 秒的三段等比压到 1 秒，边界精确', () => {
  const res = compressBetween(sampleVisemes(), LOCK_A, LOCK_B, 1.0);
  const bySyl = Object.fromEntries(res.visemes.map(v => [v.syllable, v]));

  // 三段保持比例 0.5 : 0.5 : 1.0 → 0.25 : 0.25 : 0.5
  assert.deepEqual([bySyl.ta.start, bySyl.ta.end], [2.0, 2.25]);
  assert.deepEqual([bySyl.ne.start, bySyl.ne.end], [2.25, 2.5]);
  assert.deepEqual([bySyl.ro.start, bySyl.ro.end], [2.5, 3.0]);

  // 锁定点不动
  assert.deepEqual([bySyl.sa.start, bySyl.sa.end], [1.6, 2.0]);
  assert.deepEqual([bySyl.wa.start, bySyl.wa.end], [4.0, 4.5]);

  // 区间外的口型不动
  assert.deepEqual([bySyl.ka.start, bySyl.ka.end], [1.2, 1.6]);
  assert.deepEqual([bySyl.ya.start, bySyl.ya.end], [5.5, 5.9]);

  assert.equal(res.clamped.length, 0);
});

test('相邻口型的交接边界只出现一次', () => {
  const res = compressBetween(sampleVisemes(), LOCK_A, LOCK_B, 1.0);
  const b = boundaries(res.visemes);
  // 2.25 与 2.5 是两段共有的交接点，去重后各出现一次
  assert.equal(b.filter(t => Math.abs(t - 2.25) < 1e-9).length, 1);
  assert.equal(b.filter(t => Math.abs(t - 2.5) < 1e-9).length, 1);
  // 交接处确实连续：ta.end === ne.start，ne.end === ro.start
  const bySyl = Object.fromEntries(res.visemes.map(v => [v.syllable, v]));
  assert.equal(bySyl.ta.end, bySyl.ne.start);
  assert.equal(bySyl.ne.end, bySyl.ro.start);
});

test('压缩到下限：能指出相对超长的是哪一段', () => {
  // 0.5:0.5:1.0 压到 0.3s → 0.075/0.075/0.15，前两段短于 MIN_DURATION 被钳住
  const res = compressBetween(sampleVisemes(), LOCK_A, LOCK_B, 0.3);
  assert.deepEqual(res.clamped.map(v => v.syllable), ['ta', 'ne']);
  const bySyl = Object.fromEntries(res.visemes.map(v => [v.syllable, v]));
  assert.ok(Math.abs((bySyl.ta.end - bySyl.ta.start) - MIN_DURATION) < 1e-9);
  assert.ok(Math.abs((bySyl.ne.end - bySyl.ne.start) - MIN_DURATION) < 1e-9);
  assert.ok(Math.abs((bySyl.ro.end - bySyl.ro.start) - 0.15) < 1e-9);
  assert.equal(bySyl.ro.clamped ?? false, false);
});

test('剪掉空白：后面的普通口型前移，锁定的保留原定时刻并标出', () => {
  const res = cutRange(sampleVisemes(), 4.6, 5.4); // 剪掉 0.8s 空白
  const bySyl = Object.fromEntries(res.visemes.map(v => [v.syllable, v]));

  // 剪切点之前不动
  assert.deepEqual([bySyl.wa.start, bySyl.wa.end], [4.0, 4.5]);
  // 之后未锁定的前移 0.8
  assert.deepEqual([bySyl.ya.start, bySyl.ya.end], [4.7, 5.1]);
  assert.deepEqual([bySyl.re.start, bySyl.re.end], [5.1, 5.5]);
  // 锁定的 ko 保留原定时刻并标出
  assert.deepEqual([bySyl.ko.start, bySyl.ko.end], [6.3, 6.8]);
  assert.equal(bySyl.ko.keptOriginal, true);
  assert.equal(bySyl.ya.keptOriginal ?? false, false);
  // 此处间距充足，无挤压提示
  assert.deepEqual(res.warnings, []);
});

test('剪切后锁定口型挤到邻居时给出提示', () => {
  const vs: Viseme[] = [
    { id: 'a', syllable: 'aa', start: 0.0, end: 0.5, locked: false, color: '#000' },
    { id: 'b', syllable: 'bb', start: 3.0, end: 3.5, locked: true, color: '#000' },
    { id: 'c', syllable: 'cc', start: 4.0, end: 4.5, locked: false, color: '#000' },
  ];
  // 剪掉 [1.0, 2.5)：cc 前移 1.5 → 2.5–3.0，与保留在 3.0 的锁定 bb 首尾相抵
  const res = cutRange(vs, 1.0, 2.5);
  const c = res.visemes.find(v => v.syllable === 'cc')!;
  assert.deepEqual([c.start, c.end], [2.5, 3.0]);
  assert.equal(res.warnings.length, 1);
  assert.match(res.warnings[0], /bb/);
  assert.match(res.warnings[0], /cc/);
});

test('试听只取选区，时间从选区起点算', () => {
  const clicks = previewClicks(sampleVisemes(), 2.1, 3.1);
  assert.deepEqual(
    clicks.map(c => [c.syllable, c.time]),
    [['ta', 0], ['ne', 0.4], ['ro', 0.9]],
  );
});

test('撤销后试听取样回到原时间', () => {
  const original = sampleVisemes();
  const before = previewClicks(original, 0, 7);

  const snapshot = original.map(v => ({ ...v })); // 模拟编辑前快照
  const compressed = compressBetween(original, LOCK_A, LOCK_B, 1.0).visemes;
  assert.notDeepEqual(previewClicks(compressed, 0, 7), before);

  const restored = snapshot; // 撤销
  assert.deepEqual(previewClicks(restored, 0, 7), before);
});
