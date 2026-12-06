/* Node 运行:node tests/core.test.js */
const assert = require('assert');
const C = require('../js/core.js');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('  ✓ ' + name);
  } catch (e) {
    console.error('  ✗ ' + name);
    console.error('    ' + e.message);
    process.exitCode = 1;
  }
}
function approx(a, b, eps) {
  return Math.abs(a - b) <= (eps || 1e-9);
}

console.log('单位解析与量纲:');
test('g、mg 解析为同一量纲、比例相差 1000', () => {
  const g = C.parseUnit('g').unit;
  const mg = C.parseUnit('mg').unit;
  assert.ok(C.dimsEqual(g.dims, mg.dims));
  assert.ok(approx(g.scale / mg.scale, 1000));
});
test('g/L 与 mg/mL 量纲相同(质量/体积)', () => {
  const a = C.parseUnit('g/L').unit;
  const b = C.parseUnit('mg/mL').unit;
  assert.ok(C.dimsEqual(a.dims, b.dims));
  assert.deepEqual(a.dims, { mass: 1, length: -3 });
});
test('未知单位报错而非静默', () => {
  assert.equal(C.parseUnit('xyz').ok, false);
  assert.ok(/未知单位/.test(C.parseUnit('xyz').error));
});
test('µ/μ 与上标字符归一化', () => {
  assert.ok(C.parseUnit('µg').ok);
  assert.ok(C.parseUnit('cm³').ok);
  assert.ok(C.parseUnit('kg·m/s²').ok);
});
test('无量纲单位 %', () => {
  const u = C.parseUnit('%').unit;
  assert.deepEqual(u.dims, {});
  assert.equal(u.scale, 0.01);
});

console.log('单位换算:');
test('12.5 g = 12500 mg', () => {
  const r = C.convertValue(12.5, C.parseUnit('g').unit, C.parseUnit('mg').unit);
  assert.ok(r.ok);
  assert.ok(approx(r.value, 12500));
});
test('2 g/L = 2 mg/mL', () => {
  const r = C.convertValue(2, C.parseUnit('g/L').unit, C.parseUnit('mg/mL').unit);
  assert.ok(r.ok);
  assert.ok(approx(r.value, 2));
});
test('量纲不同拒绝换算并给出两侧量纲', () => {
  const r = C.convertValue(1, C.parseUnit('g').unit, C.parseUnit('mL').unit);
  assert.equal(r.ok, false);
  assert.ok(/量纲不同/.test(r.error));
});
test('0.5 L = 500 mL', () => {
  const r = C.convertValue(0.5, C.parseUnit('L').unit, C.parseUnit('mL').unit);
  assert.ok(approx(r.value, 500));
});

console.log('公式解析:');
test('词法错误带字符位置', () => {
  const p = C.parseFormula('C1 + @');
  assert.ok(p.error && p.error.start !== undefined);
});
test('括号不匹配带位置', () => {
  assert.ok(C.parseFormula('(C1+C2').error);
  assert.ok(C.parseFormula('C1)').error);
});
test('空公式报错', () => assert.ok(C.parseFormula('   ').error));

console.log('求值与量纲推导:');
function evalOnce(rows, group) {
  const model = { groups: ['A', 'B'], rows };
  return C.computeAll(model).results;
}
test('g 与 mg 相加自动统一到左侧单位', () => {
  const rows = [
    { id: 'a', code: 'C1', type: 'base', formula: '', groups: { A: { value: 1, unit: 'g' }, B: { value: 1, unit: 'mg' } } },
    { id: 'b', code: 'C2', type: 'base', formula: '', groups: { A: { value: 500, unit: 'mg' }, B: { value: 1, unit: 'mg' } } },
    { id: 'c', code: 'C3', type: 'computed', formula: 'C1+C2', groups: { A: { value: '', unit: '' }, B: { value: '', unit: '' } } },
  ];
  const res = evalOnce(rows, 'A');
  assert.ok(res.c.A.ok);
  assert.ok(approx(res.c.A.value, 1.5));
  assert.equal(res.c.A.unit.label, 'g');
});
test('量纲不同的加减报错', () => {
  const rows = [
    { id: 'a', code: 'C1', type: 'base', formula: '', groups: { A: { value: 1, unit: 'g' }, B: { value: 1, unit: 'g' } } },
    { id: 'b', code: 'C2', type: 'base', formula: '', groups: { A: { value: 1, unit: 'mL' }, B: { value: 1, unit: 'mL' } } },
    { id: 'c', code: 'C3', type: 'computed', formula: 'C1+C2', groups: { A: { value: '', unit: '' }, B: { value: '', unit: '' } } },
  ];
  const res = evalOnce(rows);
  assert.equal(res.c.A.ok, false);
  assert.ok(/量纲不同/.test(res.c.A.error.message));
});
test('g/mL 推导为质量/体积量纲', () => {
  const rows = [
    { id: 'a', code: 'C1', type: 'base', formula: '', groups: { A: { value: 10, unit: 'g' }, B: { value: 10, unit: 'g' } } },
    { id: 'b', code: 'C2', type: 'base', formula: '', groups: { A: { value: 2, unit: 'mL' }, B: { value: 2, unit: 'mL' } } },
    { id: 'c', code: 'C3', type: 'computed', formula: 'C1/C2', groups: { A: { value: '', unit: '' }, B: { value: '', unit: '' } } },
  ];
  const res = evalOnce(rows);
  assert.ok(res.c.A.ok);
  assert.ok(approx(res.c.A.value, 5));
  assert.deepEqual(res.c.A.unit.dims, { mass: 1, length: -3 });
});
test('除以零产生非有限值错误而非 Infinity', () => {
  const rows = [
    { id: 'a', code: 'C1', type: 'base', formula: '', groups: { A: { value: 1, unit: 'g' }, B: { value: 1, unit: 'g' } } },
    { id: 'b', code: 'C2', type: 'base', formula: '', groups: { A: { value: 0, unit: 'g' }, B: { value: 0, unit: 'g' } } },
    { id: 'c', code: 'C3', type: 'computed', formula: 'C1/C2', groups: { A: { value: '', unit: '' }, B: { value: '', unit: '' } } },
  ];
  const res = evalOnce(rows);
  assert.equal(res.c.A.ok, false);
});
test('log 参数带量纲时报错;无量纲正常', () => {
  const rows = [
    { id: 'a', code: 'C1', type: 'base', formula: '', groups: { A: { value: 100, unit: 'g' }, B: { value: 100, unit: 'g' } } },
    { id: 'b', code: 'C2', type: 'base', formula: '', groups: { A: { value: 100, unit: '' }, B: { value: 100, unit: '' } } },
    { id: 'c', code: 'C3', type: 'computed', formula: 'log(C1)', groups: { A: { value: '', unit: '' }, B: { value: '', unit: '' } } },
    { id: 'd', code: 'C4', type: 'computed', formula: 'log(C2)', groups: { A: { value: '', unit: '' }, B: { value: '', unit: '' } } },
  ];
  const res = evalOnce(rows);
  assert.equal(res.c.A.ok, false);
  assert.ok(res.d.A.ok && approx(res.d.A.value, 2));
});
test('缺失引用带公式内位置', () => {
  const rows = [
    { id: 'c', code: 'C3', type: 'computed', formula: 'C1+1', groups: { A: { value: '', unit: '' }, B: { value: '', unit: '' } } },
  ];
  const res = evalOnce(rows);
  assert.equal(res.c.A.ok, false);
  assert.ok(/找不到/.test(res.c.A.error.message));
  assert.ok(res.c.A.error.span);
});
test('上游错误向下传播时指明来源行', () => {
  const rows = [
    { id: 'a', code: 'C1', type: 'base', formula: '', groups: { A: { value: '', unit: 'g' }, B: { value: '', unit: 'g' } } },
    { id: 'b', code: 'C2', type: 'computed', formula: 'C1*2', groups: { A: { value: '', unit: '' }, B: { value: '', unit: '' } } },
    { id: 'c', code: 'C3', type: 'computed', formula: 'C2+1', groups: { A: { value: '', unit: '' }, B: { value: '', unit: '' } } },
  ];
  const res = evalOnce(rows);
  assert.equal(res.c.A.ok, false);
  assert.ok(/C2/.test(res.c.A.error.message));
});

console.log('循环检测:');
test('自我引用定位 C3 → C3', () => {
  const rows = [
    { id: 'c', code: 'C3', type: 'computed', formula: 'C3+1', groups: { A: { value: '', unit: '' }, B: { value: '', unit: '' } } },
  ];
  const { cycles, inCycle } = C.detectCycles(rows, C.buildRefMap(rows));
  assert.ok(cycles.some((p) => p.join(' → ').indexOf('C3 → C3') >= 0));
  assert.ok(inCycle.has('c'));
});
test('多行循环给出完整路径 C3 → C4 → C3', () => {
  const rows = [
    { id: 'a', code: 'C3', type: 'computed', formula: 'C4', groups: { A: { value: '', unit: '' }, B: { value: '', unit: '' } } },
    { id: 'b', code: 'C4', type: 'computed', formula: 'C3', groups: { A: { value: '', unit: '' }, B: { value: '', unit: '' } } },
  ];
  const { cycles } = C.detectCycles(rows, C.buildRefMap(rows));
  assert.ok(cycles.some((p) => p.join(' → ') === 'C3 → C4 → C3' || p.join(' → ') === 'C4 → C3 → C4'));
});

console.log('引用稳定性(增删移动):');
test('删除中间行后下游按代号报“找不到”而非错位', () => {
  const m = C.sampleModel();
  const before = C.computeAll(m);
  assert.ok(before.results[m.rows[2].id].A.ok);
  m.rows.splice(0, 1); // 删掉 C1
  const after = C.computeAll(m);
  const c3 = m.rows.find((r) => r.code === 'C3');
  assert.equal(after.results[c3.id].A.ok, false);
  assert.ok(/C1/.test(after.results[c3.id].A.error.message));
});
test('移动行顺序不影响结果', () => {
  const m1 = C.sampleModel();
  const m2 = C.deepClone(m1);
  const first = m2.rows.shift();
  m2.rows.splice(3, 0, first);
  const r1 = C.computeAll(m1).results;
  const r2 = C.computeAll(m2).results;
  for (const row of m1.rows) {
    assert.equal(r1[row.id].A.ok, r2[row.id].A.ok);
    if (r1[row.id].A.ok) assert.ok(approx(r1[row.id].A.value, r2[row.id].A.value));
  }
});
test('新增行分配未占用代号', () => {
  const m = C.sampleModel();
  const code = C.nextCode(m.rows);
  assert.equal(code, 'C11');
  m.rows.splice(2, 1);
  assert.equal(C.nextCode(m.rows), 'C3');
});

console.log('影响闭包:');
test('修改基础量列出全部下游', () => {
  const m = C.sampleModel();
  const { dependents } = C.computeAll(m);
  const impacted = C.impactClosure([m.rows[0].id], dependents);
  const codes = m.rows.filter((r) => impacted.has(r.id)).map((r) => r.code).sort();
  // C1 -> C3 -> C7,C10;且 C10 还经 C9/C8
  assert.ok(codes.includes('C3') && codes.includes('C7') && codes.includes('C10'));
});

console.log('示例数据整体计算:');
test('A 组质量浓度 12.5g/250mL = 50 g/L', () => {
  const m = C.sampleModel();
  const res = C.computeAll(m).results;
  const c3 = m.rows.find((r) => r.code === 'C3');
  assert.ok(res[c3.id].A.ok);
  assert.ok(approx(res[c3.id].A.value, 0.05, 1e-9));
  assert.equal(res[c3.id].A.unit.label, 'g/mL');
});
test('B 组 2500mg/0.5L 得到 5000 mg/L(=5 g/L),与 A 组量纲一致', () => {
  const m = C.sampleModel();
  const res = C.computeAll(m).results;
  const c3 = m.rows.find((r) => r.code === 'C3');
  assert.ok(res[c3.id].B.ok);
  assert.ok(approx(res[c3.id].B.value, 5000, 1e-6));
  assert.equal(res[c3.id].B.unit.label, 'mg/L');
  assert.ok(C.dimsEqual(res[c3.id].A.unit.dims, res[c3.id].B.unit.dims));
});
test('示例两组的稀释倍数均为 10', () => {
  const m = C.sampleModel();
  const res = C.computeAll(m).results;
  const c6 = m.rows.find((r) => r.code === 'C6');
  assert.ok(approx(res[c6.id].A.value, 10));
  assert.ok(approx(res[c6.id].B.value, 10));
});
test('示例 V0:结果量纲为体积(g/L·mL 与 g/mL 相消)', () => {
  const m = C.sampleModel();
  const res = C.computeAll(m).results;
  const c10 = m.rows.find((r) => r.code === 'C10');
  assert.ok(res[c10.id].A.ok);
  assert.deepEqual(res[c10.id].A.unit.dims, { length: 3 });
});
test('B 组 mg/mL 混用下 V0 量纲仍为体积(数值按各行单位自动统一)', () => {
  const m = C.sampleModel();
  const res = C.computeAll(m).results;
  const c10 = m.rows.find((r) => r.code === 'C10');
  assert.ok(res[c10.id].B.ok);
  assert.deepEqual(res[c10.id].B.unit.dims, { length: 3 });
});
test('mL^2/L 这类等价组合规范显示为单一体积单位 mL', () => {
  const m = C.sampleModel();
  const res = C.computeAll(m).results;
  const c10 = m.rows.find((r) => r.code === 'C10');
  assert.equal(res[c10.id].A.unit.label, 'mL');
  assert.ok(approx(res[c10.id].A.value, 20, 1e-6));
  assert.equal(res[c10.id].B.unit.label, 'mL');
  assert.ok(approx(res[c10.id].B.value, 160, 1e-6));
});

console.log('历史快照:');
test('撤销把数值和公式一起回退', () => {
  const m = C.sampleModel();
  const h = new C.History();
  h.commit(m, '初始');
  const m2 = C.deepClone(m);
  m2.rows[0].groups.A.value = '999';
  m2.rows[2].formula = 'C1*C2';
  const back = h.undo(m2);
  assert.ok(back);
  assert.equal(back.model.rows[0].groups.A.value, '12.5');
  assert.equal(back.model.rows[2].formula, 'C1/C2');
});
test('beginEdit 未改动时 finishEdit 不留历史', () => {
  const m = C.sampleModel();
  const h = new C.History();
  h.beginEdit(m, '尝试编辑');
  h.finishEdit();
  assert.equal(h.undo(m), null);
});
test('重做恢复', () => {
  const m = C.sampleModel();
  const h = new C.History();
  h.commit(m, '初始');
  const m2 = C.deepClone(m);
  m2.rows[0].groups.A.value = '1';
  const back = h.undo(m2);
  const fwd = h.redo(back.model);
  assert.equal(fwd.model.rows[0].groups.A.value, '1');
});

console.log('序列化与修复:');
test('修复缺失/重复代号与非法类型', () => {
  const bad = {
    rows: [
      { id: 'x', code: 'C1', name: 'a', type: 'weird', formula: '1', groups: { A: { value: 1, unit: 'g' }, B: { value: 2, unit: 'g' } } },
      { code: 'C1', name: 'b', formula: '2', groups: { A: { value: 1, unit: 'g' }, B: { value: 2, unit: 'g' } } },
      { name: 'c', formula: '3' },
    ],
  };
  const v = C.validateModel(bad);
  assert.ok(v.ok && v.problems.length >= 3);
  const fixed = C.repairModel(bad);
  const codes = fixed.rows.map((r) => r.code);
  assert.equal(new Set(codes).size, codes.length);
  assert.equal(fixed.rows[0].type, 'computed');
  assert.ok(fixed.rows[2].groups.A && fixed.rows[2].groups.B);
});
test('序列化往返一致', () => {
  const m = C.sampleModel();
  const text = C.serialize(m);
  const parsed = JSON.parse(text);
  const fixed = C.repairModel(parsed.model);
  assert.deepEqual(fixed.rows.map((r) => r.code), m.rows.map((r) => r.code));
  assert.equal(fixed.rows[0].groups.A.value, '12.5');
});

console.log('\n' + passed + ' 项通过' + (process.exitCode ? ',存在失败' : ''));
