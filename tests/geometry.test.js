import { test } from 'node:test';
import assert from 'node:assert/strict';
import { snapPosition, screenToWorldDelta, overflowAgainst, effectiveLocalRect } from '../src/geometry.js';

test('吸附在世界坐标下判定，与缩放倍率无关', () => {
  const targets = [{ id: 'a', pos: 30 }];
  // 阈值 2mm：1.5mm 处吸附
  const r1 = snapPosition(28.5, targets, 2);
  assert.equal(r1.snapped, true);
  assert.equal(r1.pos, 30);
  // 2.5mm 处不吸附
  const r2 = snapPosition(27.5, targets, 2);
  assert.equal(r2.snapped, false);
  assert.equal(r2.pos, 27.5);
});

test('屏幕像素位移按 zoom 换算成世界位移，倍率不同结果一致地反映真实 mm', () => {
  // 同样移动 20px：100% 倍率 = 20mm，200% 倍率 = 10mm
  assert.equal(screenToWorldDelta(20, 1), 20);
  assert.equal(screenToWorldDelta(20, 2), 10);
  assert.equal(screenToWorldDelta(20, 0.5), 40);
});

test('越界检测给出各方向超出量', () => {
  const bounds = { x: 0, y: 0, w: 100, h: 50 };
  assert.equal(overflowAgainst(bounds, { x: 10, y: 10, w: 20, h: 20 }), null);
  const o = overflowAgainst(bounds, { x: -5, y: 40, w: 110, h: 20 });
  assert.equal(o.left, 5);    // -5
  assert.equal(o.right, 5);   // -5+110-100
  assert.equal(o.bottom, 10); // 40+20-50
  assert.equal(o.top, 0);
});

test('元素矩形 = 锚点 + 模板偏移 + 例外偏移', () => {
  const el = { dx: 0, dy: 0, w: 30, h: 8 };
  const r = effectiveLocalRect(el, 12, 30, { dx: 4, dy: -2 });
  assert.deepEqual(r, { x: 16, y: 28, w: 30, h: 8 });
});
