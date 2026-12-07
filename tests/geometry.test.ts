import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applySim,
  fitSimilarity,
  invertSim,
  composeSim,
  normalizeAngleDeg,
  simAngleDeg,
  simScale,
  type FitPointPair,
  type Similarity,
  type Vec2,
} from '../src/geometry/transform.ts';
import { clipSegment, clipPolyline, clipPolygon, rectContains } from '../src/geometry/clip.ts';

const T: Similarity = { a: Math.cos(Math.PI / 2) * 0.5, b: Math.sin(Math.PI / 2) * 0.5, tx: 420, ty: 40 };

function pair(id: string, source: Vec2, target: Vec2, enabled = true): FitPointPair {
  return { id, source, target, enabled };
}

test('已知 90°+半缩变换：3 点即可数值还原', () => {
  const src: Vec2[] = [
    { x: 120, y: 120 },
    { x: 500, y: 120 },
    { x: 500, y: 520 },
  ];
  const pairs = src.map((p, i) => pair(`p${i}`, p, applySim(T, p)));
  const fit = fitSimilarity(pairs);
  assert.ok(fit.sim);
  const sim = fit.sim!;
  assert.ok(Math.abs(sim.a - T.a) < 1e-9);
  assert.ok(Math.abs(sim.b - T.b) < 1e-9);
  assert.ok(Math.abs(sim.tx - T.tx) < 1e-8);
  assert.ok(Math.abs(sim.ty - T.ty) < 1e-8);
  assert.ok(fit.rms < 1e-7);
  assert.ok(Math.abs((fit.fittedScale ?? 0) - 0.5) < 1e-9);
  assert.ok(Math.abs((fit.fittedAngleDeg ?? 0) - 90) < 1e-8);
  assert.equal(fit.outlierIds.length, 0);
});

test('零点位：明确返回 none，不编造变换', () => {
  const fit = fitSimilarity([]);
  assert.equal(fit.status, 'none');
  assert.equal(fit.sim, null);
  assert.equal(fit.warnings[0].code, 'NO_POINTS');
});

test('单点位：只约束平移，并警告旋转缩放不可观测', () => {
  const fit = fitSimilarity([pair('p1', { x: 10, y: 20 }, { x: 110, y: -30 })]);
  assert.equal(fit.status, 'translation-only');
  assert.ok(fit.sim);
  assert.deepEqual(applySim(fit.sim, { x: 10, y: 20 }), { x: 110, y: -30 });
  assert.equal(fit.sim.a, 1);
  assert.equal(fit.sim.b, 0);
  assert.ok(fit.warnings.some((w) => w.code === 'SINGLE_POINT'));
});

test('源点完全重合：拒绝给出看似没问题的变换', () => {
  const pairs = [
    pair('p1', { x: 5, y: 5 }, { x: 10, y: 10 }),
    pair('p2', { x: 5, y: 5 }, { x: 20, y: 40 }),
  ];
  const fit = fitSimilarity(pairs);
  assert.equal(fit.sim, null);
  assert.equal(fit.status, 'ill-conditioned');
  assert.ok(fit.warnings.some((w) => w.code === 'COINCIDENT_SOURCE'));
});

test('点几乎挤在一起：触发近重合警告且条件数高', () => {
  const pairs = [
    pair('p1', { x: 0, y: 0 }, { x: 0, y: 0 }),
    pair('p2', { x: 0.2, y: 0 }, { x: 0.4, y: 0 }),
    pair('p3', { x: 400, y: 300 }, applySim(T, { x: 400, y: 300 })),
  ];
  const fit = fitSimilarity(pairs);
  assert.ok(fit.warnings.some((w) => w.code === 'NEAR_COINCIDENT'));
});

test('一点偏开 5 格：该点被标为离群，其余点拟合仍准确', () => {
  const src: Vec2[] = [
    { x: 120, y: 120 },
    { x: 310, y: 120 },
    { x: 500, y: 120 },
    { x: 500, y: 520 },
  ];
  const grid = 40;
  const pairs = src.map((p, i) => {
    const t = applySim(T, p);
    if (i === 1) t.x += 5 * grid * 0.5; // B 的格距是 A 的一半
    return pair(`p${i}`, p, t);
  });
  const fit = fitSimilarity(pairs);
  assert.ok(fit.sim);
  assert.deepEqual(fit.outlierIds, ['p1']);
  assert.ok(fit.warnings.some((w) => w.code === 'OUTLIER'));
  // 全点 LS 被坏点带偏（角度/尺度失真），这正是不能直接采信的原因
  assert.ok(Math.abs(simScale(fit.sim!) - 0.5) > 0.02);
  // RANSAC 共识集参考变换应把其余 3 个干净点拉回真值
  assert.ok(fit.consensusSim);
  assert.deepEqual([...fit.consensusIds].sort(), ['p0', 'p2', 'p3']);
  assert.ok(Math.abs(simScale(fit.consensusSim) - 0.5) < 1e-9);
  assert.ok(Math.abs(normalizeAngleDeg(simAngleDeg(fit.consensusSim) - 90)) < 1e-8);
  assert.ok(fit.consensusRms < 1e-7);
  const r1 = fit.residuals.get('p1')!;
  const r0 = fit.residuals.get('p0')!;
  assert.ok(r1 > r0);
});

test('两点位：残差恒零但给出无冗余警告', () => {
  const pairs = [
    pair('p1', { x: 0, y: 0 }, applySim(T, { x: 0, y: 0 })),
    pair('p2', { x: 300, y: 200 }, applySim(T, { x: 300, y: 200 })),
  ];
  const fit = fitSimilarity(pairs);
  assert.ok(fit.sim);
  assert.ok(fit.rms < 1e-7 && fit.rms >= 0);
  assert.ok(fit.warnings.some((w) => w.code === 'NO_REDUNDANCY'));
});

test('疑似互换的两个点：给出 SWAP_SUSPECT', () => {
  const src: Vec2[] = [
    { x: 100, y: 100 },
    { x: 400, y: 100 },
    { x: 250, y: 400 },
  ];
  const targets = src.map((p) => applySim(T, p));
  [targets[0], targets[1]] = [targets[1], targets[0]];
  const pairs = src.map((p, i) => pair(`p${i}`, p, targets[i]));
  const fit = fitSimilarity(pairs);
  assert.ok(fit.warnings.some((w) => w.code === 'SWAP_SUSPECT'));
});

test('禁用一处后只用剩余点求解，禁用点仍显示残差', () => {
  const pairs = [
    pair('p0', { x: 120, y: 120 }, applySim(T, { x: 120, y: 120 })),
    pair('p1', { x: 310, y: 120 }, applySim(T, { x: 310, y: 120 })),
    pair('p2', { x: 500, y: 120 }, applySim(T, { x: 500, y: 120 })),
    pair('p3', { x: 500, y: 520 }, applySim(T, { x: 500, y: 520 })),
  ];
  pairs[1].enabled = false;
  const fit = fitSimilarity(pairs);
  assert.ok(fit.sim);
  assert.equal(fit.n, 3);
  assert.ok(fit.residuals.has('p1'));
  assert.ok(Math.abs(simScale(fit.sim!) - 0.5) < 1e-9);
});

test('变换求逆与复合：invert(T)∘T = 单位', () => {
  const inv = invertSim(T);
  const id = composeSim(inv, T);
  assert.ok(Math.abs(id.a - 1) < 1e-12);
  assert.ok(Math.abs(id.b) < 1e-12);
  assert.ok(Math.abs(id.tx) < 1e-10);
  assert.ok(Math.abs(id.ty) < 1e-10);
});

test('Liang–Barsky 线段裁剪：穿出框的线只保留框内段', () => {
  const r = { x: 0, y: 0, w: 100, h: 100 };
  const seg = clipSegment({ x: -50, y: 50 }, { x: 150, y: 50 }, r)!;
  assert.deepEqual(seg[0], { x: 0, y: 50 });
  assert.deepEqual(seg[1], { x: 100, y: 50 });
  assert.equal(clipSegment({ x: -50, y: -50 }, { x: -10, y: -10 }, r), null);
});

test('折线裁剪：半截线得到一个可见段和两个超边点', () => {
  const r = { x: 0, y: 0, w: 100, h: 100 };
  const res = clipPolyline(
    [
      { x: -40, y: 20 },
      { x: 50, y: 60 },
      { x: 140, y: 90 },
    ],
    r,
  );
  assert.equal(res.runs.length, 1);
  assert.equal(res.overEdgePoints.length, 2);
  assert.ok(rectContains(r, res.runs[0].visible[0]));
});

test('多边形裁剪：超出部分被切掉且结果仍是凸多边形顶点', () => {
  const r = { x: 0, y: 0, w: 100, h: 100 };
  const out = clipPolygon(
    [
      { x: 50, y: 50 },
      { x: 150, y: 50 },
      { x: 150, y: 150 },
    ],
    r,
  );
  assert.equal(out.length, 3);
  for (const p of out) assert.ok(rectContains(r, p));
});
