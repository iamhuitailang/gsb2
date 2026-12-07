import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  raycast, needleTip, plateFrame, needleDirection, normalize,
  lightAt, buildTrack, measureAt, SAMPLE_KEYFRAMES, DEFAULT_KEYFRAMES,
  edgePoint,
} from '../src/geometry.js';

const horizontalCfg = (overrides = {}) => ({
  origin: { x: 0, y: 0 },
  alphaDeg: 0,      // 盘面水平，盘右 = 房间右
  betaDeg: 0,       // 针垂直于盘面（直立）
  needleL: 2,       // 针高 2 格
  halfW: 3,         // 半宽 3 格（共 6 格）
  ...overrides,
});

// 左上来光、水平与竖直分量等大 → d = (√2/2, −√2/2)
const D_45 = { x: Math.SQRT1_2, y: -Math.SQRT1_2 };

test('题5a：直立2格针、水平盘，45°来光，影子在针根右边2格', () => {
  const cfg = horizontalCfg();
  const tip = needleTip(cfg);
  assert.deepEqual(tip, { x: 0, y: 2 });

  const r = raycast(cfg, D_45);
  assert.equal(r.status, 'intersect');
  assert.equal(r.inside, true);
  assert.ok(Math.abs(r.s - 2) < 1e-9, `s 应为 2，实际 ${r.s}`);
  assert.ok(Math.abs(r.point.x - 2) < 1e-9);
  assert.ok(Math.abs(r.point.y - 0) < 1e-9);
});

test('题5b：右边界收到1格后，同一影子应标成从右边缘越界', () => {
  const cfg = horizontalCfg({ halfW: 1 });
  const r = raycast(cfg, D_45);
  assert.equal(r.status, 'intersect');
  assert.equal(r.inside, false);
  assert.equal(r.edge, 'right');
  // 理论落点仍然给出（s=2），只是越出盘面
  assert.ok(Math.abs(r.s - 2) < 1e-9);

  // 边缘本身位于 s = +1
  const edge = edgePoint(cfg, 'right');
  assert.ok(Math.abs(edge.x - 1) < 1e-9);
});

test('光线与盘面平行：明确返回 parallel 状态', () => {
  const wall = horizontalCfg({ alphaDeg: 90 }); // 挂墙，盘面竖直
  // 光竖直行进 → 与竖直盘面平行
  const r = raycast(wall, normalize(0, 1));
  assert.equal(r.status, 'parallel');
});

test('光从盘面背面来：明确返回 back 状态', () => {
  const wall = horizontalCfg({ alphaDeg: 90 }); // 法向朝左
  // 光水平向左行进 → 从右侧（背面）来
  const r = raycast(wall, normalize(-1, 0));
  assert.equal(r.status, 'back');
});

test('挂墙盘正面来光：影子落在盘内（光向右下行进，影子在针根下方）', () => {
  const wall = horizontalCfg({ alphaDeg: 90 });
  const r = raycast(wall, normalize(1, -0.5)); // 从左上向右下，正面（左侧）来光
  assert.equal(r.status, 'intersect');
  assert.ok(r.inside);
  assert.ok(r.s < 0, `盘右方向朝上，向下的影子 s 应为负，实际 ${r.s}`);
});

test('关键帧方向：给定时刻返回样例中的原始方向', () => {
  const d0 = lightAt(DEFAULT_KEYFRAMES, 0);
  assert.ok(Math.abs(d0.x - Math.SQRT1_2) < 1e-9);
  assert.ok(Math.abs(d0.y + Math.SQRT1_2) < 1e-9);

  const d2 = lightAt(DEFAULT_KEYFRAMES, 2);
  assert.ok(Math.abs(d2.x) < 1e-9);
  assert.ok(Math.abs(d2.y + 1) < 1e-9);
});

test('中间时刻：t=0.5 为两关键帧方向的归一化插值', () => {
  const d = lightAt(DEFAULT_KEYFRAMES, 0.5);
  const expected = normalize(
    (DEFAULT_KEYFRAMES[0].x + DEFAULT_KEYFRAMES[1].x) / 2,
    (DEFAULT_KEYFRAMES[0].y + DEFAULT_KEYFRAMES[1].y) / 2,
  );
  assert.ok(Math.abs(d.x - expected.x) < 1e-12);
  assert.ok(Math.abs(d.y - expected.y) < 1e-12);
  assert.ok(Math.abs(Math.hypot(d.x, d.y) - 1) < 1e-12);
});

test('改变盘朝向后来光仍以房间为准：相同 d 在两种朝向下结果不同但都自洽', () => {
  const d = normalize(1, -1);
  const flat = raycast(horizontalCfg({ halfW: 5 }), d);
  const wall = raycast(horizontalCfg({ alphaDeg: 90, halfW: 5 }), d);
  assert.ok(flat.inside && wall.inside);
  // 水平盘：影子在根右侧（s>0，房间 +x）；挂墙盘：影子沿盘右（房间 +y）方向向下
  assert.ok(flat.point.x > 0 && Math.abs(flat.point.y) < 1e-9);
  assert.ok(Math.abs(wall.point.x) < 1e-9 && wall.point.y < 0);
});

test('影迹分段：越出后重入，两段可见记录分开', () => {
  // 专门构造的来回方向：顶光(影在根) → 45°(影到+2) → 顶光(回到根)
  // 盘半宽 1 格：inside → 从右边缘越出 → 再从右边缘回到盘内
  const keyframes = [
    { t: 0, x: 0, y: -1 },
    { t: 1, x: Math.SQRT1_2, y: -Math.SQRT1_2 },
    { t: 2, x: 0, y: -1 },
  ];
  const cfg = horizontalCfg({ halfW: 1 });
  const track = buildTrack(cfg, keyframes, 0.025);
  assert.equal(track.segments.length, 2, `应有两段可见影迹，实际 ${track.segments.length}`);
  // 存在 exit 与 enter 两类越界事件，且都发生在右边缘
  const exits = track.crossings.filter((c) => c.direction === 'exit');
  const enters = track.crossings.filter((c) => c.direction === 'enter');
  assert.equal(exits.length, 1);
  assert.equal(enters.length, 1);
  assert.equal(exits[0].edge, 'right');
  assert.equal(enters[0].edge, 'right');
  // 越界事件精确落在边缘格位上
  for (const c of track.crossings) {
    assert.ok(Math.abs(Math.abs(c.s) - cfg.halfW) < 1e-6);
    assert.ok(c.t > 0 && c.t < 2);
  }
});

test('挂墙盘整日影迹包含平行与背面区间，无落点时刻仍保留在采样中', () => {
  const wall = horizontalCfg({ alphaDeg: 90, halfW: 3 });
  const track = buildTrack(wall, DEFAULT_KEYFRAMES, 0.05);
  const reasons = new Set(track.gaps.flatMap((g) => [g.reason]));
  assert.ok(reasons.has('parallel'), '应包含平行无落点区间');
  assert.ok(reasons.has('back'), '应包含背面来光区间');
  // 每个采样时刻都可“测量”（带状态），采样数与时间网格一致
  assert.equal(track.samples.length, 81);
  assert.equal(track.samples.every((s) => typeof s.t === 'number'), true);
});

test('题5试样任意时刻结果一致（关键帧同方向）', () => {
  const cfg = horizontalCfg({ halfW: 3 });
  for (const t of [0, 0.37, 1.5, 2.8, 4]) {
    const m = measureAt(cfg, SAMPLE_KEYFRAMES, t);
    assert.equal(m.result.status, 'intersect');
    assert.ok(Math.abs(m.result.s - 2) < 1e-9);
  }
});

test('影针可倾：倾角让针头偏移，影子随之移动', () => {
  const upright = needleDirection(0, 0);
  assert.deepEqual(upright, { x: 0, y: 1 });
  const tilted = raycast(horizontalCfg({ betaDeg: 30, halfW: 5 }), D_45);
  const straight = raycast(horizontalCfg({ halfW: 5 }), D_45);
  assert.equal(tilted.status, 'intersect');
  assert.notEqual(tilted.s, straight.s); // 倾角改变落点
});

test('标架自洽：r 与 n 垂直且均为单位向量', () => {
  for (const alpha of [-180, -90, 0, 45, 90, 135, 180]) {
    const { r, n } = plateFrame(alpha);
    assert.ok(Math.abs(r.x * n.x + r.y * n.y) < 1e-12);
    assert.ok(Math.abs(Math.hypot(r.x, r.y) - 1) < 1e-12);
    assert.ok(Math.abs(Math.hypot(n.x, n.y) - 1) < 1e-12);
  }
});
