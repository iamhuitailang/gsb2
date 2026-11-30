/* 纯 Node 测试：node tests/geometry.test.js（无需依赖、无需浏览器） */
const assert = require("assert");
const PT = require("../geometry.js");

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

/* 内置 30mm 样例坐标（与 index.html 的 buildPieces 保持一致） */
const A_R1 = { x: 12, y: 12 };
const A_R2 = { x: 42, y: 12 };
const B_S1 = { x: 10, y: 10 };
const B_S2 = { x: 40, y: 10 };

console.log("1) 30mm 样例距离");
check("A 片 R1-R2 相距 30.00mm", () => {
  assert.strictEqual(PT.dist(A_R1, A_R2), 30);
});
check("B 片 S1-S2 相距 30.00mm", () => {
  assert.strictEqual(PT.dist(B_S1, B_S2), 30);
});

console.log("2) 翻面/转向后距离与原版方位保持不变");
const orientations = [
  { flipped: false, rotationDeg: 0 },
  { flipped: true, rotationDeg: 0 },
  { flipped: true, rotationDeg: 90 },
  { flipped: false, rotationDeg: 137 },
  { flipped: true, rotationDeg: 255 },
];
const origAz = PT.azimuth(A_R1, A_R2);
for (const o of orientations) {
  check(`朝向 ${JSON.stringify(o)} 下距离仍为 30mm`, () => {
    const p1 = PT.applyOrient(A_R1, o);
    const p2 = PT.applyOrient(A_R2, o);
    assert.ok(Math.abs(PT.dist(p1, p2) - 30) < 1e-9);
  });
}
check("原版坐标方位角在任意朝向下读数相同（水平向右为 0°）", () => {
  assert.strictEqual(origAz, 0);
  for (const o of orientations) {
    /* 测量始终在原版坐标结算，而非纸面坐标 */
    assert.strictEqual(PT.azimuth(A_R1, A_R2), origAz);
    /* 翻面后屏幕/纸面方位确实镜像，证明两个角度是不同概念 */
    const paperAz = PT.azimuth(PT.applyOrient(A_R1, o), PT.applyOrient(A_R2, o));
    if (o.flipped) assert.notStrictEqual(PT.normDeg(paperAz), origAz);
  }
});

console.log("3) 原版 <-> 纸面坐标往返一致");
for (const o of orientations) {
  check(`往返变换 ${JSON.stringify(o)}`, () => {
    const p = { x: 23.5, y: -17.25 };
    const back = PT.invertOrient(PT.applyOrient(p, o), o);
    assert.ok(Math.abs(back.x - p.x) < 1e-9 && Math.abs(back.y - p.y) < 1e-9);
  });
}

console.log("4) 屏幕 <-> 纸面相机往返，且缩放平移不改变测量");
check("相机往返还原坐标", () => {
  const cam = { zoom: 3.2, pan: { x: 11, y: -9 } };
  const paper = { x: 24, y: 36 };
  const scr = PT.toScreen(paper, cam, 520);
  const back = PT.toPaper(scr, cam, 520);
  assert.ok(Math.abs(back.x - paper.x) < 1e-9 && Math.abs(back.y - paper.y) < 1e-9);
});
check("改变 zoom/pan 后，原版两点距离结算完全不变", () => {
  const m = { p1: A_R1, p2: A_R2 };
  const before = PT.dist(m.p1, m.p2);
  const o = { flipped: false, rotationDeg: 0 };
  const pixelAt = (z) => {
    const cam = { zoom: z, pan: { x: 50 * z, y: -30 * z } };
    const s1 = PT.toScreen(PT.applyOrient(m.p1, o), cam, 520);
    const s2 = PT.toScreen(PT.applyOrient(m.p2, o), cam, 520);
    return PT.dist(s1, s2);
  };
  /* 屏幕像素距离随 zoom 线性变化（30mm × zoom），证明像素读数与物理测量是两回事 */
  assert.ok(Math.abs(pixelAt(2) - 60) < 1e-9);
  assert.ok(Math.abs(pixelAt(4.8) - 144) < 1e-9);
  assert.notStrictEqual(pixelAt(0.4), pixelAt(4.8));
  /* 测量函数读的是原版坐标，与相机无关 */
  assert.strictEqual(PT.dist(m.p1, m.p2), before);
  assert.strictEqual(before, 30);
});

console.log("5) 对齐平移：锚点重合，且只平移、不缩放");
check("alignShift 使 B 锚点纸面位置与 A 锚点重合", () => {
  const oA = { flipped: false, rotationDeg: 0 };
  const oB = { flipped: false, rotationDeg: 0 };
  const shift = PT.alignShift(A_R2, oA, B_S2, oB);
  const bMoved = PT.add(PT.applyOrient(B_S2, oB), shift);
  const aPos = PT.applyOrient(A_R2, oA);
  assert.ok(Math.abs(bMoved.x - aPos.x) < 1e-9 && Math.abs(bMoved.y - aPos.y) < 1e-9);
});
check("翻面状态下对齐平移后锚点依然重合", () => {
  const oA = { flipped: true, rotationDeg: 45 };
  const oB = { flipped: true, rotationDeg: 45 };
  const shift = PT.alignShift(A_R2, oA, B_S2, oB);
  const bMoved = PT.add(PT.applyOrient(B_S2, oB), shift);
  const aPos = PT.applyOrient(A_R2, oA);
  assert.ok(Math.abs(bMoved.x - aPos.x) < 1e-9 && Math.abs(bMoved.y - aPos.y) < 1e-9);
});
check("对齐位移不改变 B 片任意两点间距（1:1 刚体约束）", () => {
  const oB = { flipped: true, rotationDeg: 90 };
  const shift = PT.alignShift(A_R2, { flipped: false, rotationDeg: 0 }, B_S2, oB);
  const t1 = PT.add(PT.applyOrient(B_S1, oB), shift);
  const t2 = PT.add(PT.applyOrient(B_S2, oB), shift);
  assert.ok(Math.abs(PT.dist(t1, t2) - 30) < 1e-9);
});

console.log("6) 点在多边形内判定");
check("轮廓内外判定正确", () => {
  const poly = [[0, 0], [90, 0], [90, 120], [0, 120]];
  assert.strictEqual(PT.pointInPolygon({ x: 10, y: 10 }, poly), true);
  assert.strictEqual(PT.pointInPolygon({ x: 200, y: 200 }, poly), false);
});

console.log(`\n全部 ${passed} 项断言通过。`);
