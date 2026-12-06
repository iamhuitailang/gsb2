import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeSection } from '../src/core/intersection.js';
import { buildContours } from '../src/core/contours.js';
import { makeBox, makeOpenBox, makeHoledBox, makeBlindHoleBox, meshBounds } from '../src/core/meshgen.js';
import { parseSTL } from '../src/core/meshio.js';
import { writeBinarySTL } from '../src/core/meshio.js';
import { convertLength, convertArea } from '../src/core/units.js';

const cut = (mesh, normal, point, tolerance) => {
  const plane = { normal, point };
  const section = computeSection(mesh, plane, tolerance ? { tolerance } : {});
  return buildContours(section, plane);
};

const countDuplicateSegments = (section) => {
  const keys = new Set();
  let dup = 0;
  for (const s of section.segments) {
    const k = s.a < s.b ? `${s.a}-${s.b}` : `${s.b}-${s.a}`;
    if (keys.has(k)) dup++;
    keys.add(k);
  }
  return dup;
};

test('普通盒子正中横切：1 条闭合外轮廓，面积=宽×深', () => {
  const mesh = makeBox(100, 60, 40);
  const r = cut(mesh, [0, 1, 0], [0, 0, 0]);
  assert.equal(r.summary.closed, 1);
  assert.equal(r.summary.open, 0);
  assert.equal(r.summary.holes, 0);
  const c = r.contours[0];
  assert.ok(c.closed);
  assert.equal(c.role, 'outer');
  assert.ok(Math.abs(c.area - 100 * 40) < 1e-6);
  assert.ok(Math.abs(c.length - 2 * (100 + 40)) < 1e-6);
  assert.ok(Math.abs(r.summary.totalEnclosedArea - 100 * 40) < 1e-6);
});

test('切面经过顶点：无重复线段、无零长度线', () => {
  const mesh = makeBox(100, 60, 40);
  // 平面 y=30 恰好经过顶面 4 个顶点
  const section = computeSection(mesh, { normal: [0, 1, 0], point: [0, 30, 0] });
  assert.equal(countDuplicateSegments(section), 0);
  const r = buildContours(section, { normal: [0, 1, 0], point: [0, 30, 0] });
  assert.equal(r.summary.closed, 1);
  assert.ok(Math.abs(r.contours[0].area - 100 * 40) < 1e-6);
  assert.ok(section.segments.every((s) => s.a !== s.b));
});

test('切面包含整条边（贴面）：边只出现一次，无叠线', () => {
  const mesh = makeBox(100, 60, 40);
  // 平面 z=20 与整个顶面贴面
  const section = computeSection(mesh, { normal: [0, 0, 1], point: [0, 0, 20] });
  assert.equal(countDuplicateSegments(section), 0);
  const r = buildContours(section, { normal: [0, 0, 1], point: [0, 0, 20] });
  assert.equal(r.summary.closed, 1);
  assert.ok(Math.abs(r.contours[0].area - 100 * 60) < 1e-6);
});

test('各类退化切法（过顶点/过棱/贴面/斜切过角）均无重复段与零长度段', () => {
  const mesh = makeBox(120, 80, 60);
  const cases = [
    { normal: [0, 1, 0], point: [0, 40, 0] },   // 过顶点
    { normal: [0, 0, 1], point: [0, 0, 30] },   // 贴面
    { normal: [1, 0, 0], point: [60, 0, 0] },   // 过棱
    { normal: [1, 1, 0], point: [60, 40, 0] },  // 斜切过角点
    { normal: [0, 1, 0], point: [0, 0, 0] },    // 正中
  ];
  for (const plane of cases) {
    const s = computeSection(mesh, plane);
    assert.equal(countDuplicateSegments(s), 0);
    assert.ok(s.segments.every((g) => g.a !== g.b));
  }
  // 盲孔盒切到孔底（贴面）同样无叠线
  const blind = makeBlindHoleBox(120, 80, 60, 15, 50);
  const s2 = computeSection(blind, { normal: [0, 1, 0], point: [0, -10, 0] });
  assert.equal(countDuplicateSegments(s2), 0);
  assert.ok(s2.segments.every((g) => g.a !== g.b));
});

test('法向反向（旋转后切回来）：盲孔盒轮廓与面积一致', () => {
  const mesh = makeBlindHoleBox(120, 80, 60, 15, 50);
  const p1 = { normal: [0, 1, 0], point: [0, 0, 0] };
  const p2 = { normal: [0, -1, 0], point: [0, 0, 0] };
  const r1 = buildContours(computeSection(mesh, p1), p1);
  const r2 = buildContours(computeSection(mesh, p2), p2);
  assert.equal(r1.summary.closed, r2.summary.closed);
  assert.equal(r1.contours.length, r2.contours.length);
  assert.ok(Math.abs(r1.summary.totalEnclosedArea - r2.summary.totalEnclosedArea) < 1e-6);
});

test('盲孔盒水平切：外轮廓+嵌套孔洞，围合面积正确扣除', () => {
  // 盒子 120×80×60，盲孔 r=15 深 50，孔底在 y=-10
  const mesh = makeBlindHoleBox(120, 80, 60, 15, 50);
  const r = cut(mesh, [0, 1, 0], [0, 0, 0]); // y=0 在孔底以上
  assert.equal(r.summary.closed, 2);
  assert.equal(r.summary.holes, 1);
  assert.equal(r.summary.open, 0);
  const outer = r.contours.find((c) => c.role === 'outer');
  const hole = r.contours.find((c) => c.role === 'hole');
  assert.equal(hole.parentId, outer.id);
  assert.ok(Math.abs(outer.area - 120 * 60) < 1e-2);
  // 48 边折线近似圆，面积略小于理想圆，给 1% 容差
  assert.ok(Math.abs(hole.area - Math.PI * 15 * 15) / (Math.PI * 225) < 0.01);
  // 围合面积 = 外框 - 圆孔；孔洞自身不给独立围合面积
  assert.ok(Math.abs(outer.regionArea - (120 * 60 - hole.area)) < 1e-2);
  assert.equal(hole.regionArea, null);
  assert.ok(Math.abs(r.summary.totalEnclosedArea - outer.regionArea) < 1e-9);
  // 每条轮廓都能回溯到源网格面
  assert.ok(outer.faces.length > 0 && hole.faces.length > 0);
});

test('盲孔盒切到孔底以下：孔洞消失，只剩完整外轮廓', () => {
  const mesh = makeBlindHoleBox(120, 80, 60, 15, 50); // 孔底 y=-10
  const r = cut(mesh, [0, 1, 0], [0, -20, 0]);
  assert.equal(r.summary.closed, 1);
  assert.equal(r.summary.holes, 0);
  assert.ok(Math.abs(r.contours[0].area - 120 * 60) < 1e-2);
});

test('通孔盒任何横向切面：贯通槽把实体分成两个分离闭合条（非嵌套）', () => {
  const mesh = makeHoledBox(120, 80, 60, 18);
  for (const yy of [0, 10]) {
    const r = cut(mesh, [0, 1, 0], [0, yy, 0]);
    assert.equal(r.summary.holes, 0);
    assert.equal(r.summary.closed, 2);
    assert.ok(r.contours.every((c) => c.closed && c.role === 'outer'));
  }
});

test('通孔盒沿孔轴竖切：分成两个闭合轮廓，不产生孔洞误判', () => {
  const mesh = makeHoledBox(120, 80, 60, 18);
  const r = cut(mesh, [0, 0, 1], [0, 0, 0]);
  assert.equal(r.summary.closed, 2);
  assert.equal(r.summary.holes, 0);
  assert.equal(r.summary.open, 0);
});

test('缺面盒子切到开口：断开边不给面积，断口不补面', () => {
  const mesh = makeOpenBox(100, 80, 60); // 缺 +Y 顶面
  // 竖切平面 x=0：顶部因缺面而断开
  const r = cut(mesh, [1, 0, 0], [0, 0, 0]);
  assert.ok(r.summary.open >= 1);
  for (const c of r.contours) {
    if (!c.closed) {
      assert.equal(c.area, null);
      assert.equal(c.regionArea, null);
    }
  }
});

test('缺面盒子在闭合高度处横切：仍得到闭合轮廓并给面积', () => {
  const mesh = makeOpenBox(100, 80, 60);
  const r = cut(mesh, [0, 1, 0], [0, 0, 0]);
  assert.equal(r.summary.closed, 1);
  assert.equal(r.summary.open, 0);
  assert.ok(Math.abs(r.contours[0].area - 100 * 60) < 1e-6);
});

test('重复剖切结果确定性一致（含容差吸附）', () => {
  const mesh = makeHoledBox(120, 80, 60, 18, 32);
  const plane = { normal: [0.3, 1, 0.2], point: [1, -2, 3] };
  const r1 = buildContours(computeSection(mesh, plane), plane);
  const r2 = buildContours(computeSection(mesh, plane), plane);
  assert.deepEqual(
    r1.contours.map((c) => [c.closed, c.points.length, c.length.toFixed(9)]),
    r2.contours.map((c) => [c.closed, c.points.length, c.length.toFixed(9)])
  );
});

test('旋转切面后再切回原朝向：结果与直接剖切完全一致', () => {
  // 模拟 UI 中 gizmo 旋转到任意朝向后归位：用归一化法向 + 等效法向
  const mesh = makeBlindHoleBox(120, 80, 60, 15, 50);
  const direct = { normal: [0, 1, 0], point: [0, 5, 0] };
  // 先旋转（非单位法向、含负分量），再切回
  const rotated = { normal: [0.37, 0.81, -0.45], point: [0, 5, 0] };
  const back = { normal: [0, 1, 0], point: [0, 5, 0] };
  const rDirect = buildContours(computeSection(mesh, direct), direct);
  const rRotated = buildContours(computeSection(mesh, rotated), rotated);
  const rBack = buildContours(computeSection(mesh, back), back);
  // 切回后与直接剖切的轮廓数、点数、面积、周长逐项一致
  assert.equal(rBack.contours.length, rDirect.contours.length);
  assert.deepEqual(
    rBack.contours.map((c) => [c.closed, c.role, c.points.length]),
    rDirect.contours.map((c) => [c.closed, c.role, c.points.length])
  );
  for (let i = 0; i < rBack.contours.length; i++) {
    assert.ok(Math.abs(rBack.contours[i].area - rDirect.contours[i].area) < 1e-9);
    assert.ok(Math.abs(rBack.contours[i].length - rDirect.contours[i].length) < 1e-9);
  }
  // 旋转过程本身也产出有效结果（引擎不报错，轮廓/断口分类字段完整）
  assert.ok(rRotated.contours.every((c) => typeof c.closed === 'boolean' && c.length > 0));
  // 斜切可能切到盲孔开口而合法地产生断开边，此时断口不得给面积
  for (const c of rRotated.contours) {
    if (!c.closed) assert.equal(c.regionArea, null);
  }
});

test('STL 二进制往返后剖切结果一致', async () => {
  const mesh = makeBox(100, 60, 40);
  const blob = writeBinarySTL(mesh);
  const buf = await blob.arrayBuffer();
  const reparsed = parseSTL(buf);
  const r1 = cut(mesh, [0, 1, 0], [0, 0, 0]);
  const r2 = cut(reparsed, [0, 1, 0], [0, 0, 0]);
  assert.equal(r2.summary.closed, 1);
  assert.ok(Math.abs(r1.contours[0].area - r2.contours[0].area) < 1e-3);
});

test('单位换算：长度与面积同源，导出标注共用同一系数', () => {
  assert.ok(Math.abs(convertLength(100, 'cm') - 10) < 1e-12);
  assert.ok(Math.abs(convertArea(10000, 'cm') - 100) < 1e-12);
  assert.ok(Math.abs(convertLength(25.4, 'in') - 1) < 1e-12);
  assert.ok(Math.abs(convertLength(1000, 'm') - 1) < 1e-12);
});

test('样例网格包围盒尺寸正确、通孔网格水密（边界面数合理）', () => {
  const holed = makeHoledBox(120, 80, 60, 18);
  const b = meshBounds(holed);
  assert.deepEqual(b.size.map((v) => v.toFixed(6)), ['120.000000', '80.000000', '60.000000']);
  const open = makeOpenBox(100, 80, 60);
  // 6 面盒共 12 三角形，缺 1 面剩 10
  assert.equal(open.indices.length / 3, 10);
  assert.equal(makeBox(100, 80, 60).indices.length / 3, 12);
});
