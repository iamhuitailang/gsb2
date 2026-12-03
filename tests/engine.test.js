/* 从 index.html 抽取 ENGINE 段并做几何规则测试。运行：node tests/engine.test.js */
"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const m = html.match(/\/\* ENGINE_BEGIN \*\/([\s\S]*?)\/\* ENGINE_END \*\//);
assert(m, "找不到 ENGINE 标记段");
const sandbox = { module: { exports: {} }, console };
sandbox.exports = sandbox.module.exports;
vm.createContext(sandbox);
vm.runInContext(m[1], sandbox);
const E = sandbox.module.exports;

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log("  ✓ " + name);
}
const approx = (a, b) => assert(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);
/* vm 跨 realm 时数组原型不同，deepStrictEqual 会误报，用 JSON 深比较 */
const deepEq = (a, b) => assert.strictEqual(JSON.stringify(a), JSON.stringify(b));

/* ---------- 基础构造 ---------- */
const S = E.makeSampleState();
assert.strictEqual(S.plates.P1.thickness, 4);
assert.strictEqual(S.plates.P2.thickness, 6);

console.log("固定样例与槽面归属：");
check("上板 4×4 区域为通孔，层内自由区间覆盖整厚 [0,4]", () => {
  const L = E.buildLayers(S.stack, S.plates).layers[0];
  deepEq(E.cellFreeIntervals(L.plate, false, 3, 3), [[0, 4]]);
});
check("下板顶槽深 2：槽格自由区间 [4,6]（全局 z）即局部 [0,2]", () => {
  const L = E.buildLayers(S.stack, S.plates).layers[1];
  deepEq(E.cellFreeIntervals(L.plate, false, 3, 3), [[0, 2]]);
});
check("下板实体格无自由区间", () => {
  const L = E.buildLayers(S.stack, S.plates).layers[1];
  deepEq(E.cellFreeIntervals(L.plate, false, 0, 0), []);
});
check("翻面后顶槽变底槽：同一坐标局部区间变为 [4,6]，深度仍为 2（槽保留原加工面）", () => {
  const p = S.plates.P2;
  /* 原槽格 (3,3) 旋转后映射到 (2,2) */
  deepEq(E.cellFreeIntervals(p, true, 2, 2), [[4, 6]]);
  const v = E.effectiveCell(p, true, 2, 2);
  assert.strictEqual(v.face, "bottom");
  assert.strictEqual(v.depth, 2);
});

console.log("要求5：细销插深 6 格 / 翻面后 4 格：");
check("下板正向：细销(d=1) 从顶面插深 6，停在槽底", () => {
  const r = E.simulatePin(S, S.pins[0], "top");
  assert.strictEqual(r.status, "POCKET_BOTTOM");
  approx(r.depth, 6);
  approx(r.remaining, 4);
  assert.strictEqual(r.stopLayer.idx, 1);
});
check("下板翻面：细销从顶面只能插深 4，被下板顶面挡住(FACE)", () => {
  const T = JSON.parse(JSON.stringify(S));
  T.stack[1].flipped = true;
  const r = E.simulatePin(T, T.pins[0], "top");
  assert.strictEqual(r.status, "FACE");
  approx(r.depth, 4);
  approx(r.remaining, 6);
});
check("翻面后从底面探入：槽口朝下可进入 2 格停槽底", () => {
  const T = JSON.parse(JSON.stringify(S));
  T.stack[1].flipped = true;
  const r = E.simulatePin(T, T.pins[0], "bottom");
  assert.strictEqual(r.status, "POCKET_BOTTOM");
  approx(r.depth, 2);
});

console.log("要求3：侧壁判定（中心在槽内、边缘压墙）：");
check("粗销(d=2.8) 过上板通孔后在 z=4 被下板槽四侧壁挡住(WALL)", () => {
  const r = E.simulatePin(S, S.pins[1], "top");
  assert.strictEqual(r.status, "WALL");
  approx(r.depth, 4);
  deepEq([...r.dirs].sort(), ["bottom", "left", "right", "top"]);
  assert.strictEqual(r.stopLayer.idx, 1);
});
check("探针偏置后报告多侧壁：中心(3.5,3)、d=2.8 时左右侧壁等贯入(各0.9)，报告 left+right", () => {
  const T = JSON.parse(JSON.stringify(S));
  T.probe = { x: 3.5, y: 3 };
  const r = E.simulatePin(T, T.pins[1], "top");
  assert.strictEqual(r.status, "WALL");
  approx(r.depth, 4);
  deepEq(r.dirs, ["left", "right"]);
});
check("干净的单侧壁：中心(3.4,3)、d=1.8（r=0.9，y向留在槽内）只压右侧壁", () => {
  const T = JSON.parse(JSON.stringify(S));
  T.probe = { x: 3.4, y: 3 };
  const r = E.simulatePin(T, { name: "中销", diameter: 1.8 }, "top");
  assert.strictEqual(r.status, "WALL");
  approx(r.depth, 4);
  deepEq(r.dirs, ["right"]);
});
check("细销(d=1) 偏移到槽边内仍可入槽到槽底，不触发侧壁", () => {
  const T = JSON.parse(JSON.stringify(S));
  T.probe = { x: 3.4, y: 3 };
  const r = E.simulatePin(T, T.pins[0], "top");
  assert.strictEqual(r.status, "POCKET_BOTTOM");
  approx(r.depth, 6);
});
check("边界约定：恰好相切(d=2, r=净空1)无贯入，按可通过处理，进入槽到槽底", () => {
  const T = JSON.parse(JSON.stringify(S));
  const r = E.simulatePin(T, { name: "临界销", diameter: 2 }, "top");
  assert.strictEqual(r.status, "POCKET_BOTTOM");
  approx(r.depth, 6);
});
check("微小超出净空(d=2.02, r=1.01)即贯入侧壁，在 z=4 WALL 挡住", () => {
  const T = JSON.parse(JSON.stringify(S));
  const r = E.simulatePin(T, { name: "临界销", diameter: 2.02 }, "top");
  assert.strictEqual(r.status, "WALL");
  approx(r.depth, 4);
  deepEq([...r.dirs].sort(), ["bottom", "left", "right", "top"]);
});

console.log("空段合并（要求2）：");
check("中心线上通孔[0,4]与顶槽[4,6]贴通 → 合并为一段 z=0..6，标记贯通两层", () => {
  const segs = E.centerLineSegments(S);
  assert.strictEqual(segs.length, 1);
  approx(segs[0].z0, 0);
  approx(segs[0].z1, 6);
  assert.strictEqual(segs[0].mergedAcross, true);
  deepEq(segs[0].layers, [0, 1]);
});
check("下板翻面后：空段为 [0,4]（上板）与 [8,10]（下板底槽），中间实板分开", () => {
  const T = JSON.parse(JSON.stringify(S));
  T.stack[1].flipped = true;
  const segs = E.centerLineSegments(T);
  assert.strictEqual(segs.length, 2);
  approx(segs[0].z0, 0); approx(segs[0].z1, 4);
  approx(segs[1].z0, 8); approx(segs[1].z1, 10);
  assert.strictEqual(segs[0].mergedAcross, false);
});

console.log("插通与底面探入：");
check("移除下板后细销插通全部 4 格", () => {
  const T = JSON.parse(JSON.stringify(S));
  T.stack = [T.stack[0]];
  const r = E.simulatePin(T, T.pins[0], "top");
  assert.strictEqual(r.status, "THROUGH");
  approx(r.depth, 4);
  approx(r.remaining, 0);
});
check("底面探入正向样例：细销先遇下板实体（底厚4），深度 0，FACE 挡住", () => {
  const r = E.simulatePin(S, S.pins[0], "bottom");
  assert.strictEqual(r.status, "FACE");
  approx(r.depth, 0);
  approx(r.stopZ, 10);
});

console.log("层序与多块板：");
check("调换层序（盲槽板在上）：细销先入顶槽 2 格即被槽底挡住", () => {
  const T = JSON.parse(JSON.stringify(S));
  T.stack = [S.stack[1], S.stack[0]];
  const r = E.simulatePin(T, T.pins[0], "top");
  assert.strictEqual(r.status, "POCKET_BOTTOM");
  approx(r.depth, 2);
});
check("buildLayers 的 z0/z1 按板厚累加", () => {
  const { layers, totalH } = E.buildLayers(S.stack, S.plates);
  approx(totalH, 10);
  approx(layers[0].z0, 0); approx(layers[0].z1, 4);
  approx(layers[1].z0, 4); approx(layers[1].z1, 10);
});

console.log("剖面模型：");
check("sectionModel 沿 Y 切给出 6 列，槽位列含通孔+顶槽合并区间 [0,6]", () => {
  const M = E.sectionModel(S, "y");
  assert.strictEqual(M.columns.length, 6);
  approx(M.totalH, 10);
  const col3 = M.columns[3];
  const iv = col3.intervals.map(v => [E.fmt(v[0]), E.fmt(v[1])]);
  deepEq(iv, [["0", "6"]]);
});
check("实体列无空区间", () => {
  const M = E.sectionModel(S, "y");
  deepEq(M.columns[0].intervals, []);
});

console.log("导入校验：");
check("validateImport 拒绝缺字段对象", () => {
  assert.throws(() => E.validateImport({ plates: {} }));
  assert.throws(() => E.validateImport("nope"));
  assert.doesNotThrow(() => E.validateImport(E.makeSampleState()));
});

console.log(`\n全部 ${passed} 项通过 ✔`);
