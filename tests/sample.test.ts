// 端到端但不依赖 DOM 的集成测试：示例生成 -> 对应点 -> 拟合 -> 裁切超边。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateSheetA, generateSheetB, defaultCorrespondences, demoFreeStrokes, demoGuideLines } from '../src/geometry/sample.ts';
import { featureLocalPosition } from '../src/geometry/types.ts';
import { fitSimilarity, applySim, simScale, simAngleDeg, normalizeAngleDeg } from '../src/geometry/transform.ts';
import { clipPolyline } from '../src/geometry/clip.ts';

test('示例 B 确为 A 的 +90°、0.5 倍相似拷贝（形状/格距/印刷线）', () => {
  const A = generateSheetA();
  const B = generateSheetB(A);
  assert.ok(B.groundTruth);
  assert.equal(Math.round(simScale(B.groundTruth!) * 100), 50);
  assert.equal(Math.round(simAngleDeg(B.groundTruth!)), 90);
  assert.equal(B.gridSize, A.gridSize * 0.5);
  assert.equal(B.shapes.length, A.shapes.length);
  assert.equal(B.baseLines.length, A.baseLines.length);
  for (let i = 0; i < A.shapes.length; i++) {
    const expect = applySim(B.groundTruth!, A.shapes[i].center);
    assert.ok(Math.abs(B.shapes[i].center.x - expect.x) < 1e-9);
    assert.ok(Math.abs(B.shapes[i].center.y - expect.y) < 1e-9);
  }
});

test('默认对应点（全部图形中心）拟合结果与真值一致且残差为 0', () => {
  const A = generateSheetA();
  const B = generateSheetB(A);
  const pairs = defaultCorrespondences(A, B).map((c) => ({
    id: c.id,
    source: featureLocalPosition(A, c.featureA)!,
    target: featureLocalPosition(B, c.featureB)!,
    enabled: true,
  }));
  assert.ok(pairs.length >= 6);
  const fit = fitSimilarity(pairs);
  assert.equal(fit.status, 'exact');
  assert.ok(fit.rms < 1e-7);
  assert.ok(Math.abs(simScale(fit.sim!) - 0.5) < 1e-9);
  assert.equal(normalizeAngleDeg(simAngleDeg(fit.sim!)), 90);
  assert.equal(fit.outlierIds.length, 0);
});

test('B 的裁切框确实把部分印刷线切成半截并产生超边点', () => {
  const A = generateSheetA();
  const B = generateSheetB(A);
  let clippedCount = 0;
  let overEdgeTotal = 0;
  for (const line of B.baseLines) {
    const res = clipPolyline(line.points, B.crop);
    if (res.overEdgePoints.length > 0) clippedCount += 1;
    overEdgeTotal += res.overEdgePoints.length;
    for (const run of res.runs) {
      for (const p of run.visible) {
        assert.ok(
          p.x >= B.crop.x - 1e-9 && p.x <= B.crop.x + B.crop.w + 1e-9 &&
          p.y >= B.crop.y - 1e-9 && p.y <= B.crop.y + B.crop.h + 1e-9,
        );
      }
    }
  }
  assert.ok(clippedCount >= 2, `至少两条线被裁切，实际 ${clippedCount}`);
  assert.ok(overEdgeTotal >= 4, `至少 4 个超边点，实际 ${overEdgeTotal}`);
});

test('演示自由线与引导线数据完整且引导锚点可解析', () => {
  const A = generateSheetA();
  const strokes = demoFreeStrokes();
  const guides = demoGuideLines(A);
  assert.ok(strokes.length >= 1 && strokes[0].points.length >= 3);
  assert.equal(guides.length, 1);
  const anchor = featureLocalPosition(A, guides[0].anchorFeatureId);
  assert.ok(anchor);
  assert.deepEqual(anchor, guides[0].anchorLocal);
});

test('换种子重新生成 A：图形数量/种类稳定但位置不同', () => {
  const a1 = generateSheetA(1);
  const a2 = generateSheetA(2);
  assert.equal(a1.shapes.length, a2.shapes.length);
  assert.notDeepEqual(a1.shapes[0].center, a2.shapes[0].center);
});
