// Node 侧冒烟/回归测试: 不依赖 DOM, 直接跑核心引擎。
// 运行: npm test (先 tsc 编译到 dist, 再用 node:test 执行)。
import test from "node:test";
import assert from "node:assert/strict";

import { mainScenario } from "../core/scenarios.js";
import { computeDirtyRects, expandFrames } from "../core/scene.js";
import { buildDirtyStats } from "../core/geometry.js";
import { firstDivergingFrame, replayAndVerify, runScenario } from "../core/runner.js";
import type { Rect } from "../core/types.js";

/**
 * 独立 oracle: 不使用 geometry 里的栅格实现,
 * 直接对每个画布像素做矩形不等式命中判定, 作为面积统计的对照基准。
 */
function oracleAreas(rawRects: Rect[], width: number, height: number) {
  let union = 0;
  let overlap = 0;
  let offscreen = 0;
  for (const r of rawRects) {
    const cw = Math.max(0, Math.min(width, r.x + r.w) - Math.max(0, r.x));
    const ch = Math.max(0, Math.min(height, r.y + r.h) - Math.max(0, r.y));
    offscreen += r.w * r.h - cw * ch;
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let cover = 0;
      for (const r of rawRects) {
        if (x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h) cover++;
      }
      if (cover > 0) union++;
      if (cover > 1) overlap++;
    }
  }
  return { union, overlap, offscreen };
}

function dirtyOf(frameIndex: number) {
  const frames = expandFrames(mainScenario);
  const prev = frames[frameIndex - 1];
  const cur = frames[frameIndex];
  const raw = computeDirtyRects(prev.cards, cur.cards);
  return {
    raw,
    stats: buildDirtyStats(raw, mainScenario.width, mainScenario.height),
    oracle: oracleAreas(raw, mainScenario.width, mainScenario.height),
  };
}

test("无故障时每帧局部重画都与全量结果逐像素一致", () => {
  const results = runScenario(mainScenario);
  assert.equal(results.length, mainScenario.frames.length);
  for (const r of results) {
    assert.ok(
      r.diff.equal,
      `第 ${r.frameIndex} 帧出现 ${r.diff.diffPixels} 个差异像素`,
    );
    assert.equal(r.diff.diffPixels, 0);
    assert.equal(r.diff.hashFull, r.diff.hashPartial);
  }
});

test("同一份事件重跑两次, 像素哈希完全一致(确定性)", () => {
  const replay = replayAndVerify(mainScenario);
  for (const row of replay) {
    assert.ok(row.identical, `第 ${row.frameIndex} 帧回放结果不一致`);
  }
});

test("每帧的并集/重叠/图外面积都与独立逐像素 oracle 一致", () => {
  for (let f = 1; f < mainScenario.frames.length; f++) {
    const { stats, oracle } = dirtyOf(f);
    assert.equal(stats.unionArea, oracle.union, `帧${f} 并集面积不符`);
    assert.equal(stats.overlapArea, oracle.overlap, `帧${f} 重叠面积不符`);
    assert.equal(
      stats.totalOffscreenArea,
      oracle.offscreen,
      `帧${f} 图外面积不符`,
    );
    // 恒等关系: 直接相加面积 = 并集 + 多重覆盖的重复计数。
    assert.ok(stats.sumRectArea >= stats.unionArea);
  }
});

test("帧1 前景移开: 旧/新两个不相交脏矩形, 旧位置必须参与重画", () => {
  const { raw, stats } = dirtyOf(1);
  assert.equal(raw.length, 2);
  assert.equal(stats.overlapArea, 0);
  assert.equal(stats.totalOffscreenArea, 0);
  // 可手算: 两张 110x70 卡片包围盒, 互不相交。
  assert.equal(stats.unionArea, 2 * 110 * 70);
  assert.equal(stats.repaintPixels, stats.unionArea);
});

test("帧2 两处变化相叠: 四个脏矩形存在重叠, 重叠像素只重画一次", () => {
  const { stats } = dirtyOf(2);
  assert.equal(stats.rects.length, 4);
  assert.ok(stats.overlapArea > 0);
  assert.ok(stats.unionArea < stats.sumRectArea);
});

test("帧3 两处变化分开: 无重叠, 重画面积为两矩形之和", () => {
  const { stats } = dirtyOf(3);
  assert.equal(stats.overlapArea, 0);
  assert.equal(stats.unionArea, stats.sumRectArea);
});

test("帧4 互换顺序: 仅两张互换卡片的包围盒被标脏", () => {
  const { raw, stats } = dirtyOf(4);
  assert.equal(raw.length, 2);
  const frames = expandFrames(mainScenario);
  const expected = [frames[4].cards[4], frames[4].cards[5]]
    .filter((c) => c.id === "swap-a" || c.id === "swap-b")
    .map((c) => ({ x: c.x, y: c.y, w: c.w, h: c.h }));
  for (const r of raw) {
    assert.ok(
      expected.some((e) => e.x === r.x && e.y === r.y && e.w === r.w && e.h === r.h),
      `意外的脏矩形 ${JSON.stringify(r)}`,
    );
  }
  assert.ok(stats.unionArea > 0);
  assert.ok(runScenario(mainScenario)[4].diff.equal);
});

test("帧5 删除: 只有被删卡片的包围盒一个脏矩形", () => {
  const { raw, stats } = dirtyOf(5);
  assert.equal(raw.length, 1);
  assert.deepEqual(raw[0], { x: 220, y: 85, w: 80, h: 60 });
  assert.equal(stats.unionArea, 80 * 60);
});

test("帧6 图外区域按实际面积裁剪, 移动与透明度变化的脏区域部分相交", () => {
  const { stats } = dirtyOf(6);
  // 可手算: top 新位置 (285,195,110x70) 右边出界 35px、底边出界 25px。
  // 图外面积 = 右条 35*70=2450 + 底条(扣除右下角) 25*75=1875 = 4325,
  // 旧位置 (190,150,110x70) 底边也出界 25px: 25*75=1800, 合计 6125。
  assert.equal(stats.totalOffscreenArea, 6125);
  // swap-a (30,30,70x55) 与 top 旧位置 (190,150,110x70) 在 15x25=375 的区域重叠。
  assert.equal(stats.overlapArea, 375);
});

test("帧7 空帧: 零重画且与全量一致", () => {
  const frame7 = runScenario(mainScenario)[7];
  assert.equal(frame7.dirty.repaintPixels, 0);
  assert.equal(frame7.dirty.rects.length, 0);
  assert.ok(frame7.diff.equal);
});

test("ghost-old-rect 故障: 能定位第一帧分歧与差异范围", () => {
  const results = runScenario(mainScenario, { fault: "ghost-old-rect" });
  const bad = firstDivergingFrame(results);
  assert.ok(bad, "应当检测到分歧帧");
  assert.equal(bad!.frameIndex, 1);
  assert.ok(bad!.diff.diffPixels > 0);
  assert.ok(bad!.diff.diffBounds);
  assert.ok(bad!.diff.firstDiffCoord);
});

test("skip-below 故障: 漏掉下层半透明卡片同样被逐像素比对抓到", () => {
  const results = runScenario(mainScenario, { fault: "skip-below" });
  const bad = firstDivergingFrame(results);
  assert.ok(bad);
  assert.equal(bad!.frameIndex, 1);
});
