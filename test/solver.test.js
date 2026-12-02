// 精确引擎的回归测试：node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../js/solver.js');

// 课堂样例：两张红圆（物理卡 Ra/Rb）+ 一张蓝三角 B
function sampleDeck() {
  return [
    { id: 'Ra', color: 'red', shape: 'circle' },
    { id: 'Rb', color: 'red', shape: 'circle' },
    { id: 'B', color: 'blue', shape: 'triangle' }
  ];
}
const redFirst = [{ id: 'r1', kind: 'pos', pos: 1, color: 'red', shape: null }];
const triFirst = [{ id: 't1', kind: 'pos', pos: 1, color: null, shape: 'triangle' }];
const targetBlue2 = { pos: 2, color: 'blue', shape: null };

test('样例基线：无条件时第2抽蓝色在两种模式下都是 1/3（牌库均匀边际）', () => {
  for (const mode of ['without', 'with']) {
    const r = L.solve(sampleDeck(), 2, mode, [], targetBlue2);
    // 任意固定位置，边际都是 1/3
    assert.equal(r.targetHits / r.feasible, 1 / 3, mode);
  }
});

test('要求5：知道第一次红色后，不放回第2抽蓝色 = 1/2', () => {
  const r = L.solve(sampleDeck(), 2, 'without', redFirst, targetBlue2);
  assert.equal(r.total, 6);            // P(3,2)
  assert.equal(r.feasible, 4);         // 第一次是两张红圆之一
  assert.equal(r.targetHits, 2);       // 第二次为蓝三角
  assert.equal(L.fracText(r.targetHits, r.feasible), '1/2');
  // 可见情况权重：红圆→红圆 ×2，红圆→蓝三角 ×2
  const sig = new Map(r.groups.map(g => [g.parts.map(p => p.color + '|' + p.shape).join('>'), g.weight]));
  assert.equal(sig.get('red|circle>red|circle'), 2);
  assert.equal(sig.get('red|circle>blue|triangle'), 2);
});

test('要求5：知道第一次红色后，放回第2抽蓝色 = 1/3', () => {
  const r = L.solve(sampleDeck(), 2, 'with', redFirst, targetBlue2);
  assert.equal(r.total, 9);            // 3^2
  assert.equal(r.feasible, 6);         // 第一次 2 张红 × 第二次 3 张
  assert.equal(r.targetHits, 2);       // 第一次红 2 选 × 第二次蓝 1
  assert.equal(L.fracText(r.targetHits, r.feasible), '1/3');
  const sig = new Map(r.groups.map(g => [g.parts.map(p => p.color + '|' + p.shape).join('>'), g.weight]));
  assert.equal(sig.get('red|circle>red|circle'), 4);
  assert.equal(sig.get('red|circle>blue|triangle'), 2);
});

test('要求5：第一次同时标成三角形 → 两模式均无解，并定位到 红@1 与 三角@1 这组记录', () => {
  const conds = redFirst.concat(triFirst);
  for (const mode of ['without', 'with']) {
    const r = L.solve(sampleDeck(), 2, mode, conds, targetBlue2);
    assert.equal(r.feasible, 0, mode);
    const conflicts = L.findConflicts(sampleDeck(), 2, mode, conds);
    assert.equal(conflicts.length, 1, mode);
    assert.deepEqual(conflicts[0].condIds.sort(), ['r1', 't1']);
  }
});

test('要求3：跨步条件「前两抽至少一次三角形」', () => {
  const spanTri = [{
    id: 's1', kind: 'span', from: 1, to: 2,
    match: { color: null, shape: 'triangle' }, mode: 'exists', op: '=', value: 1
  }];
  const wor = L.solve(sampleDeck(), 2, 'without', spanTri, targetBlue2);
  assert.equal(wor.feasible, 4);       // 含 B 的排列：B 在第1位 2 个 + B 在第2位 2 个
  assert.equal(wor.targetHits, 2);      // 第2抽为 B 的两个
  assert.equal(L.fracText(wor.targetHits, wor.feasible), '1/2');

  const wr = L.solve(sampleDeck(), 2, 'with', spanTri, targetBlue2);
  assert.equal(wr.feasible, 5);         // 9 - 2^2（两次都只抽红圆）
  assert.equal(wr.targetHits, 3);       // 第2抽为 B：第1抽任意 3 张
  assert.equal(L.fracText(wr.targetHits, wr.feasible), '3/5');
});

test('要求3：总数观察「前两抽红色恰好 2 张」与「恰好 1 张」', () => {
  const count2 = [{ id: 'c2', kind: 'span', from: 1, to: 2, match: { color: 'red', shape: null }, mode: 'count', op: '=', value: 2 }];
  const count1 = [{ id: 'c1', kind: 'span', from: 1, to: 2, match: { color: 'red', shape: null }, mode: 'count', op: '=', value: 1 }];

  const w2 = L.solve(sampleDeck(), 2, 'without', count2, targetBlue2);
  assert.equal(w2.feasible, 2); assert.equal(w2.targetHits, 0);
  const r2 = L.solve(sampleDeck(), 2, 'with', count2, targetBlue2);
  assert.equal(r2.feasible, 4); assert.equal(r2.targetHits, 0); // 两次都是红圆物理卡

  const w1 = L.solve(sampleDeck(), 2, 'without', count1, targetBlue2);
  assert.equal(w1.feasible, 4); assert.equal(w1.targetHits, 2);
  assert.equal(L.fracText(w1.targetHits, w1.feasible), '1/2');
  const r1 = L.solve(sampleDeck(), 2, 'with', count1, targetBlue2);
  assert.equal(r1.feasible, 4); assert.equal(r1.targetHits, 2);
  assert.equal(L.fracText(r1.targetHits, r1.feasible), '1/2');
});

test('矛盾诊断能处理三条记录的极小冲突与单条不可能记录', () => {
  // 红@1 + 蓝@1 互相冲突（同位置两种颜色）
  const conds = [
    { id: 'a', kind: 'pos', pos: 1, color: 'red', shape: null },
    { id: 'b', kind: 'pos', pos: 1, color: 'blue', shape: null },
    { id: 'c', kind: 'pos', pos: 2, color: null, shape: 'circle' }
  ];
  const cf = L.findConflicts(sampleDeck(), 2, 'without', conds);
  assert.equal(cf.length, 1);
  assert.deepEqual(cf[0].condIds.sort(), ['a', 'b']);

  // 单条记录超出位置数：K=1 却要求前 2 抽红色总数=2
  const solo = [{ id: 'z', kind: 'span', from: 1, to: 2, match: { color: 'red', shape: null }, mode: 'count', op: '=', value: 2 }];
  const r = L.solve(sampleDeck(), 1, 'with', solo, { pos: 1, color: 'red', shape: null });
  assert.equal(r.feasible, 0);
  const cf2 = L.findConflicts(sampleDeck(), 1, 'with', solo);
  assert.deepEqual(cf2[0].condIds, ['z']);
});

test('不放回 K>n 被标记为配置无效而非错误分数', () => {
  const r = L.solve(sampleDeck(), 5, 'without', [], targetBlue2);
  assert.equal(r.setupInvalid, true);
  assert.equal(r.total, 0);
  const mc = L.runTrials(sampleDeck(), 5, 'without', [], targetBlue2, { trials: 50, seed: 1 });
  assert.equal(mc.invalid, true);
});

test('固定种子抽样可复现，且次数变化不影响枚举准确值', () => {
  const conds = redFirst;
  const exact = L.solve(sampleDeck(), 2, 'without', conds, targetBlue2);
  const a = L.runTrials(sampleDeck(), 2, 'without', conds, targetBlue2, { trials: 1000, seed: 20261203 });
  const b = L.runTrials(sampleDeck(), 2, 'without', conds, targetBlue2, { trials: 1000, seed: 20261203 });
  assert.deepEqual(a.log.map(x => x.seq.map(c => c.id)), b.log.map(x => x.seq.map(c => c.id)));
  assert.equal(a.trials, 1000);
  // 大样本核对频率应接近准确值 1/2（固定种子下只做宽松断言）
  const big = L.runTrials(sampleDeck(), 2, 'without', conds, targetBlue2, { trials: 20000, seed: 20261203 });
  const emp = big.hits / big.survivors;
  assert.ok(Math.abs(emp - 0.5) < 0.03, 'empirical=' + emp);
  // 枚举结果不随试抽次数变化
  const again = L.solve(sampleDeck(), 2, 'without', conds, targetBlue2);
  assert.equal(again.targetHits, exact.targetHits);
  assert.equal(again.feasible, exact.feasible);
});

test('重复卡按物理卡计数：无观察时放回 K=2 总序列 9，不放回 6', () => {
  assert.equal(L.solve(sampleDeck(), 2, 'with', [], null).total, 9);
  assert.equal(L.solve(sampleDeck(), 2, 'without', [], null).total, 6);
  assert.equal(L.solve(sampleDeck(), 3, 'without', [], null).total, 6); // P(3,3)
  assert.equal(L.solve(sampleDeck(), 3, 'with', [], null).total, 27);
});
