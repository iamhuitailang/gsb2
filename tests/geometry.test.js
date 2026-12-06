/* Node 直跑：node tests/geometry.test.js，无第三方依赖 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Geo = require('../js/geometry.js');
const Store = require('../js/store.js');

test('示例约定：层A x=4 厚 2、x=8 厚 0（尖灭），缺口内 x=4 读未知', () => {
  const m = Store.sampleWedge();
  const scans = Geo.scanModel(m);
  const A = m.layers.find((l) => l.label === 'A');
  const scan = scans.get(A.id);

  // 尖灭点 x=8
  assert.deepEqual(scan.pinch, [{ x: 8, y: 2 }]);
  assert.equal(scan.cross.length, 0);

  // x=4 落在 b2 的未见缺口 → 未知
  const rows4 = Geo.layerRowsAt(m, 4, scans);
  const a4 = rows4.find((r) => r.layerId === A.id);
  assert.equal(a4.status, 'unknown');
  assert.equal(a4.thickness, null);

  // 缺口外 x=2：上 2、下 5 → 厚 3
  const rows2 = Geo.layerRowsAt(m, 2, scans);
  const a2 = rows2.find((r) => r.layerId === A.id);
  assert.equal(a2.status, 'normal');
  assert.equal(a2.thickness, 3);

  // x=8 尖灭，厚度 0
  const rows8 = Geo.layerRowsAt(m, 8, scans);
  const a8 = rows8.find((r) => r.layerId === A.id);
  assert.equal(a8.status, 'pinch');
  assert.equal(a8.thickness, 0);

  // x=9 已在尖灭之后，层 A 两条边仍共同定义（共线段），读 pinch/共线相接而非强行补厚
  const rows9 = Geo.layerRowsAt(m, 9, scans);
  const a9 = rows9.find((r) => r.layerId === A.id);
  assert.equal(a9.thickness, 0);
  assert.ok(['pinch'].includes(a9.status));
});

test('缺口是独立数据：拖动缺口两侧顶点不会把未知中段改成连续线', () => {
  const m = Store.sampleWedge();
  const b2 = m.boundaries.find((b) => b.id === 'b2');
  const before = JSON.parse(JSON.stringify(b2.gaps));
  // 模拟拖动 x=0 与 x=8 两个顶点（缺口两边的点）
  b2.vertices[0] = { x: 0, y: 5.4 };
  b2.vertices[1] = { x: 8, y: 2.3 };
  assert.deepEqual(b2.gaps, before);
  const scans = Geo.scanModel(m);
  const A = m.layers.find((l) => l.label === 'A');
  const row = Geo.layerRowsAt(m, 4, scans).find((r) => r.layerId === A.id);
  assert.equal(row.status, 'unknown');
});

test('边线在别处交叉 → 报告相交状态与坐标', () => {
  const m = Store.sampleCross();
  const scans = Geo.scanModel(m);
  const B = m.layers.find((l) => l.label === 'B');
  const scan = scans.get(B.id);
  assert.ok(scan.cross.length >= 1, '应检出至少一个相交点');
  for (const c of scan.cross) {
    assert.ok(c.x > 6 && c.x < 9, '相交点坐标异常: ' + JSON.stringify(c));
    assert.ok(typeof c.y === 'number');
  }
  // 探测线压到相交点附近时层读数标 cross
  const c0 = scan.cross[0];
  const row = Geo.layerRowsAt(m, c0.x, scans).find((r) => r.layerId === B.id);
  assert.equal(row.status, 'cross');
});

test('缺口内部不判相交：未见的地方不报矛盾', () => {
  const m = Store.sampleWedge();
  const b1 = m.boundaries.find((b) => b.id === 'b1');
  const b2 = m.boundaries.find((b) => b.id === 'b2');
  // 把上界折进缺口范围，若错误判交会在 3..5 内报相交
  b1.vertices = [{ x: 0, y: 2 }, { x: 4, y: 7 }, { x: 10, y: 2 }];
  const scan = Geo.scanLayer(b1, b2);
  assert.ok(scan.cross.every((c) => !(c.x > 3 && c.x < 5)));
});

test('同编号层在断处两侧：编号是层属性，重开后读数不变', () => {
  const m = Store.sampleWedge();
  const revived = Store.validate(JSON.parse(JSON.stringify(m)));
  assert.deepEqual(revived.layers.map((l) => l.label), m.layers.map((l) => l.label));
  assert.equal(revived.probeX, 4);
  const scans = Geo.scanModel(revived);
  assert.equal(Geo.layerRowsAt(revived, 4, scans).find((r) => r.label === 'A').status, 'unknown');
});

test('导出→重开往返：相接、未知、相交三态与观察位置全部保留', () => {
  const m = Store.sampleCross();
  const round = Store.validate(JSON.parse(JSON.stringify(m)));
  assert.equal(round.probeX, m.probeX);
  const s1 = Geo.scanModel(m);
  const s2 = Geo.scanModel(round);
  for (const layer of m.layers) {
    assert.deepEqual(s2.get(layer.id).cross, s1.get(layer.id).cross);
    assert.deepEqual(s2.get(layer.id).pinch, s1.get(layer.id).pinch);
    assert.deepEqual(s2.get(layer.id).unknownSpans, s1.get(layer.id).unknownSpans);
  }
});

test('层在尖灭结束后的不重叠段显示 ended，不强行补厚', () => {
  const m = Store.sampleWedge();
  // 让 A 的下界只定义到 x=8
  const b2 = m.boundaries.find((b) => b.id === 'b2');
  b2.vertices = b2.vertices.filter((v) => v.x <= 8);
  const scans = Geo.scanModel(m);
  const A = m.layers.find((l) => l.label === 'A');
  const row = Geo.layerRowsAt(m, 9, scans).find((r) => r.layerId === A.id);
  assert.equal(row.status, 'ended');
  assert.equal(row.thickness, null);
});
