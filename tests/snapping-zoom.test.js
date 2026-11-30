import { test } from 'node:test';
import assert from 'node:assert/strict';
import { snapPosition, screenToWorldDelta } from '../src/geometry.js';

test('同一段世界坐标拖动，经任意 zoom 换算后吸附结果一致（需求4）', () => {
  const targets = [{ id: 'g', pos: 30 }];
  const threshold = 2.5;
  // 用户想把参考线从 12 拖到 29（距目标 30 正好 1mm，应吸附）
  for (const zoom of [0.25, 0.5, 1, 2, 3.5, 5]) {
    // 反推该倍率下需要的像素位移，再从像素换算回世界坐标
    const pxMove = (29 - 12) * zoom;
    const worldMove = screenToWorldDelta(pxMove, zoom);
    const r = snapPosition(12 + worldMove, targets, threshold);
    assert.equal(r.snapped, true, `zoom=${zoom} 应吸附`);
    assert.equal(r.pos, 30, `zoom=${zoom} 吸附到同一世界位置 30mm`);
  }
});

test('吸附阈值是世界 mm，不会因 zoom 放大而变成屏幕等距的不同物理距离', () => {
  const targets = [{ id: 'g', pos: 100 }];
  // 距目标 2.4mm 吸附、2.6mm 不吸附，与任何 zoom 无关
  assert.equal(snapPosition(97.6, targets, 2.5).snapped, true);
  assert.equal(snapPosition(97.4, targets, 2.5).snapped, false);
});
