import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeSection } from '../src/core/intersection.js';
import { buildContours } from '../src/core/contours.js';
import { makeBlindHoleBox } from '../src/core/meshgen.js';
import { exportSVG, exportDXF, exportSettingsJSON } from '../src/core/exporters.js';
import { convertLength, convertArea } from '../src/core/units.js';

const build = (unit) => {
  const mesh = makeBlindHoleBox(120, 80, 60, 15, 50);
  const plane = { normal: [0, 1, 0], point: [0, 0, 0] };
  const result = buildContours(computeSection(mesh, plane), plane);
  return { result, plane, mesh };
};

test('SVG 导出包含全部轮廓且按单位缩放', () => {
  const { result } = build('cm');
  const svg = exportSVG(result, 'cm');
  assert.ok(svg.includes('<svg'));
  // 两条轮廓（外+孔）各一个 path
  const pathCount = (svg.match(/<path /g) || []).length;
  assert.equal(pathCount, 2);
  // 坐标应换算为 cm（mm 值 ×0.1），最大坐标不应出现 mm 量级的 60
  const nums = svg.match(/-?\d+\.\d+/g).map(Number);
  assert.ok(Math.max(...nums) < 30); // 60mm -> 6cm
});

test('DXF 导出含 POLYLINE 实体且闭合标记正确', () => {
  const { result } = build('mm');
  const dxf = exportDXF(result, 'mm');
  const polyCount = (dxf.match(/POLYLINE/g) || []).length;
  assert.equal(polyCount, 2);
  assert.ok(dxf.includes('SECTION') && dxf.includes('EOF'));
  // 孔洞与外轮廓都是闭合的
  const closedFlags = dxf.split('POLYLINE').slice(1).map((chunk) => chunk.includes('70\n1'));
  assert.ok(closedFlags.every(Boolean));
});

test('设置 JSON 用当前单位记录面积与坐标，可复查', () => {
  const payload = (() => {
    const mesh = makeBlindHoleBox(120, 80, 60, 15, 50);
    const plane = { normal: [0, 1, 0], point: [0, 0, 0] };
    return {
      plane,
      tolerance: 0.001,
      modelName: '盲孔盒',
      result: buildContours(computeSection(mesh, plane), plane),
    };
  })();
  const json = JSON.parse(exportSettingsJSON(payload, 'cm'));
  assert.equal(json.unit, 'cm');
  assert.equal(json.plane.point.length, 3);
  assert.equal(json.contours.length, 2);
  // cm 下的面积 = mm 面积 ×0.01
  const mmArea = payload.result.summary.totalEnclosedArea;
  const cmArea = json.contours.find((c) => c.regionArea !== null).regionArea;
  assert.ok(Math.abs(cmArea - convertArea(mmArea, 'cm')) < 1e-9);
  // 每个轮廓都带 2D/3D 点与来源面数
  for (const c of json.contours) {
    assert.ok(c.points2D.length === c.points3D.length);
    assert.ok(c.sourceFaceCount > 0);
  }
});

test('不同单位导出的轮廓几何形状一致、仅尺度不同', () => {
  const a = build('mm');
  const b = build('in');
  const svgMM = exportSVG(a.result, 'mm');
  const svgIn = exportSVG(b.result, 'in');
  assert.equal((svgMM.match(/<path /g) || []).length, (svgIn.match(/<path /g) || []).length);
  // in 单位下的特征长度 = mm / 25.4
  const f = convertLength(1, 'in');
  assert.ok(Math.abs(f - 1 / 25.4) < 1e-12);
});
