'use strict';
const assert = require('assert');
const m = require('../js/math.js');

let passed = 0;
function ok(name, cond) {
  assert.ok(cond, name);
  passed++;
  console.log('  ✓ ' + name);
}
function close(x, y, eps) { return Math.abs(x - y) <= (eps || 1e-9); }

const ROWS3 = [
  { id: 's1', x1: 0, x2: 0, y: 5 },
  { id: 's2', x1: 1, x2: 0, y: 7 },
  { id: 's3', x1: 0, x2: 1, y: 8 },
];

console.log('场景 1: 三组标准读数反推出 c=5, a=2, b=3');
{
  const an = m.analyze(ROWS3, null);
  ok('方程组一致', an.consistent);
  ok('三个参数全部确定', an.determined.every(Boolean));
  ok('c = 5', close(an.params[0], 5));
  ok('a = 2', close(an.params[1], 2));
  ok('b = 3', close(an.params[2], 3));
  ok('无冲突记录', an.conflicts.length === 0);
  const p = m.predict(an, 2, 1);
  ok('(2,1) 预测确定', p.determined);
  ok('(2,1) 预测 = 12', close(p.value, 12));
  const res = an.residuals;
  ok('三个样本回算残差均为 0', res.every(r => close(r.residual, 0)));
}

console.log('场景 2: 去掉第三组后辅助倍率 b 无法确定（不许编造）');
{
  const two = ROWS3.slice(0, 2);
  const an = m.analyze(two, null);
  ok('方程组仍然一致', an.consistent);
  ok('c 已确定', an.determined[0]);
  ok('a 已确定', an.determined[1]);
  ok('b 无法确定', an.determined[2] === false);
  ok('b 的值为 null（不显示假结果）', an.params[2] === null);
  ok('零空间一维', an.nullspace.length === 1);
  ok('零空间只沿 b 方向', close(an.nullspace[0][2], 1) && close(an.nullspace[0][0], 0) && close(an.nullspace[0][1], 0));
  const p = m.predict(an, 2, 1);
  ok('(2,1) 预测不确定', p.determined === false && p.value === null);
  ok('预测含自由项 t', m.formatFreedom(p.base, p.coeffs).includes('t'));
  const p0 = m.predict(an, 2, 0);
  ok('x2=0 的点预测仍可确定 (=9)', p0.determined && close(p0.value, 9));
  const sug = m.suggestSamples(two.map(r => [1, r.x1, r.x2]), two.map(r => [r.x1, r.x2]), p => [1, p[0], p[1]]);
  ok('建议补一条 x2≠0 的样本', sug.length >= 1 && sug[0][1] !== 0);
  const rel = an.relations.map(r => m.formatRelation(r.coeffs, r.rhs)).join('; ');
  ok('给出确定的参数关系 (c=5, a=2)', rel.includes('c = 5') && rel.includes('a = 2'));
}

console.log('场景 3: 只剩 (0,0)->5 一组，a、b 都无法确定');
{
  const an = m.analyze([ROWS3[0]], null);
  ok('c 已确定 = 5', an.determined[0] && close(an.params[0], 5));
  ok('a、b 均无法确定', !an.determined[1] && !an.determined[2]);
  const sug = m.suggestSamples([[1, 0, 0]], [[0, 0]], p => [1, p[0], p[1]]);
  ok('建议补两组样本', sug.length === 2);
}

console.log('场景 4a: 复测样本可唯一指认误录行，并支持留一排除');
{
  // 对 (1,0) 做了复测: 一次 7 一次 99, 同点冲突直接暴露
  const bad = ROWS3.concat([{ id: 's4', x1: 1, x2: 0, y: 99 }]);
  const an = m.analyze(bad, null);
  ok('检测到矛盾', !an.consistent);
  const pairClashRows = an.conflicts.filter(c => c.pairClash).map(c => c.id);
  ok('同点冲突只涉及 s2 与 s4', pairClashRows.length === 2 &&
    pairClashRows.includes('s2') && pairClashRows.includes('s4'));
  ok('冲突列表首位是误录行之一', pairClashRows.includes(an.conflicts[0].id));
  const fix = m.analyze(bad.filter(r => r.id !== 's4'), null);
  ok('排除误录 s4 后恢复 c=5,a=2,b=3',
    fix.consistent && fix.determined.every(Boolean) &&
    close(fix.params[0], 5) && close(fix.params[1], 2) && close(fix.params[2], 3));
}

console.log('场景 4b: 无复测的矛盾无法唯一指认——诚实列出所有可疑行，不假装确定');
{
  const bad = ROWS3.concat([{ id: 's4', x1: 1, x2: 1, y: 3 }]); // 正确应为 10
  const an = m.analyze(bad, null);
  ok('检测到矛盾', !an.consistent);
  ok('没有同点证据', an.conflicts.every(c => !c.pairClash));
  ok('每一行删去后剩余系统都自洽 (soloFix 全 true)',
    an.conflicts.every(c => c.soloFix));
  ok('指标不足以区分, 全部列为可疑', an.conflicts.length === 4);
  // 参考解仍展示最小二乘结果, 但明确标注为参考
  ok('最小二乘参考解可用', an.lsUsed);
  ok('参考解接近真值 (误差被均摊)',
    close(an.params[0], 5, 2) && close(an.params[1], 2, 2) && close(an.params[2], 3, 2));
  // 排除任意一条后继续工作
  const after = m.analyze(bad.filter(r => r.id !== 's4'), null);
  ok('排除 s4 后方程组一致且参数恢复',
    after.consistent && close(after.params[2], 3));
}

console.log('场景 5: 锁定主口倍率 a=2 后，两组含 x2 方向的样本即可定出 c 与 b');
{
  const two = [
    { id: 's1', x1: 0, x2: 0, y: 5 },
    { id: 's3', x1: 0, x2: 1, y: 8 },
  ];
  const an = m.analyze(two, { kind: 'a', value: 2 });
  ok('锁定后方程组一致', an.consistent);
  ok('c、b 可定', an.determined[0] && an.determined[2]);
  ok('c = 5', close(an.params[0], 5));
  ok('b = 3', close(an.params[2], 3));
  const p = m.predict(an, 2, 1);
  ok('(2,1) 预测 = 12', p.determined && close(p.value, 12));
}

console.log('场景 5b: 锁定 a=2 但数据只含 x1 方向 —— c 可定, b 仍无法确定');
{
  const two = ROWS3.slice(0, 2);
  const an = m.analyze(two, { kind: 'a', value: 2 });
  ok('c 已确定 = 5', an.determined[0] && close(an.params[0], 5));
  ok('b 仍无法确定, 不编造', an.determined[2] === false && an.params[2] === null);
  const sug = m.suggestSamples(
    two.map(r => [1, r.x2]),
    two.map(r => [r.x1, r.x2]),
    p => [1, p[1]]);
  ok('建议补一条 x2≠0 的样本', sug.length >= 1 && sug[0][1] !== 0);
}

console.log('场景 6: 锁定错误倍率 → 与数据矛盾并报告');
{
  const an = m.analyze(ROWS3, { kind: 'a', value: 4 });
  ok('检测到矛盾', !an.consistent);
  ok('冲突记录非空', an.conflicts.length > 0);
}

console.log('场景 7: 欠定且矛盾（去掉第三组再误录）');
{
  const bad = ROWS3.slice(0, 2).concat([{ id: 's4', x1: 1, x2: 0, y: 99 }]);
  const an = m.analyze(bad, null);
  ok('检测到矛盾', !an.consistent);
  ok('b 依旧无法确定', an.determined[2] === false);
  ok('留一法能指出矛盾源 s4', an.conflicts[0].id === 's4' && an.conflicts[0].soloFix);
}

console.log('场景 8: 锁定辅助倍率 b=3，含 x1 方向数据时 c、a 可定');
{
  const rows = [
    { id: 's1', x1: 0, x2: 0, y: 5 },
    { id: 's2', x1: 1, x2: 0, y: 7 },
  ];
  const an = m.analyze(rows, { kind: 'b', value: 3 });
  ok('c、a 可定', an.determined[0] && an.determined[1]);
  ok('c = 5, a = 2', close(an.params[0], 5) && close(an.params[1], 2));
  const p = m.predict(an, 2, 1);
  ok('(2,1) 预测 = 12', p.determined && close(p.value, 12));
}

console.log('场景 9: 无数据时三个参数全部未定，建议从零开始');
{
  const an = m.analyze([], null);
  ok('全部未定', an.determined.every(d => d === false));
  const sug = m.suggestSamples([], [], p => [1, p[0], p[1]]);
  ok('建议三条样本，含 (0,0) 与两个独立方向',
    sug.length === 3 &&
    sug.some(p => p[0] === 0 && p[1] === 0) &&
    sug.some(p => p[0] === 1) &&
    sug.some(p => p[1] === 1));
}

console.log('\n全部 ' + passed + ' 条断言通过');
