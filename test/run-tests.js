#!/usr/bin/env node
/*!
 * 引擎规则测试：node test/run-tests.js
 * 纯 Node 断言，不依赖浏览器；页面里的「运行规则自检」按钮执行同一套用例。
 */
const assert = require('assert');
const E = require('../js/engine.js');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('  ✓ ' + name);
  } catch (err) {
    console.error('  ✗ ' + name + '\n    ' + (err && err.stack ? err.stack.split('\n').slice(0, 3).join('\n    ') : err));
    process.exitCode = 1;
  }
}

console.log('\n[1] 内置自检套件（含 300 轮随机不变量）');
const suite = E.runSelfTests();
suite.results.forEach((r) => {
  if (r.ok) { passed++; console.log('  ✓ ' + r.name); }
  else { console.error('  ✗ ' + r.name + ' -> ' + r.detail); process.exitCode = 1; }
});
assert.ok(suite.pass, '内置自检必须全部通过');

console.log('\n[2] 要求 5 精确脚本：长车尾巴锁道岔');
test('R0→R2 后 A=[M1,M2]，R2 扳 S1 被挡且指明 M1/A尾', () => {
  const doc = E.scenarioTailLock();
  E.appendStep(doc, { A: 'go', B: 'hold' });
  E.appendStep(doc, { A: 'go', B: 'hold' });
  assert.deepStrictEqual(doc.frames[2].trains.A.cells, ['M1', 'M2']);
  const blocked = E.toggleSwitch(doc, 'S1', 2);
  assert.strictEqual(blocked.ok, false);
  assert.ok(blocked.blockers.some((b) => b.section === 'M1' && b.train === 'A' && b.role === 'tail'));
  assert.strictEqual(doc.frames[2].sw.S1, 'main');
});
test('再走一步 R3 A=[M2,E]，同样操作扳 S1 成功', () => {
  const doc = E.scenarioTailLock();
  E.appendStep(doc, { A: 'go', B: 'hold' });
  E.appendStep(doc, { A: 'go', B: 'hold' });
  assert.strictEqual(E.toggleSwitch(doc, 'S1', 2).ok, false);
  E.appendStep(doc, { A: 'go', B: 'hold' });
  assert.deepStrictEqual(doc.frames[3].trains.A.cells, ['M2', 'E']);
  const ok = E.toggleSwitch(doc, 'S1', 3);
  assert.strictEqual(ok.ok, true);
  assert.strictEqual(doc.frames[3].sw.S1, 'siding');
});

console.log('\n[3] 要求 3：优先顺序与不偷改道');
test('冲突轮 A 胜、B 原地等待，道岔不变', () => {
  const doc = E.scenarioConflict();
  E.appendStep(doc, { A: 'go', B: 'go' });
  const f = doc.frames[1];
  assert.deepStrictEqual(f.trains.A.cells, ['M1', 'W']);
  assert.deepStrictEqual(f.trains.B.cells, ['N2', 'N1']);
  assert.strictEqual(f.report.arbitrations[0].winner, 'A');
  assert.strictEqual(f.report.perTrain.B.status, 'wait-conflict');
  assert.strictEqual(doc.frames[1].sw.S1, 'main');
  // B 的下一轮意向仍是 W（没有偷偷改道）
  const planB = E.planMove(doc.frames[1].trains.B, 'go', doc.frames[1].sw);
  assert.strictEqual(planB.target, 'W');
});

console.log('\n[4] 要求 4：交会时间线 + 中间轮重算 + 存档往返');
test('预置交会时间线在 R3 形成 Y/M 平行会车，且含成功/被挡扳动记录', () => {
  const doc = E.buildMeetTimeline();
  assert.strictEqual(doc.frames.length, 10);
  assert.deepStrictEqual(doc.frames[3].trains.A.cells, ['Y2', 'Y1']);
  assert.deepStrictEqual(doc.frames[3].trains.B.cells, ['M1', 'M2']);
  assert.strictEqual(doc.frames[0].sw.S2, 'siding');
  assert.strictEqual(doc.frames[6].sw.S2, 'main');
  assert.strictEqual(doc.frames[8].sw.S1, 'siding');
  const log = doc.eventLog.join('\n');
  assert.ok(log.includes('试扳 S1 被挡') && log.includes('M1'));
  assert.ok(log.includes('试扳 S2 被挡') && log.includes('Y2'));
});
test('改写 R3-A 为倒退后重算，道岔状态序列不变，存档往返保留全部轮次', () => {
  const doc = E.buildMeetTimeline();
  const swBefore = doc.frames.map((f) => f.sw.S1 + f.sw.S2).join('|');
  E.setRoundCommand(doc, 3, 'A', 'back');
  const swAfter = doc.frames.map((f) => f.sw.S1 + f.sw.S2).join('|');
  assert.strictEqual(swAfter, swBefore);
  const restored = E.deserialize(E.serialize(doc));
  assert.strictEqual(restored.frames.length, doc.frames.length);
  restored.frames.forEach((f, i) => {
    assert.strictEqual(f.sw.S1, doc.frames[i].sw.S1);
    assert.strictEqual(f.sw.S2, doc.frames[i].sw.S2);
    assert.deepStrictEqual(f.action, doc.frames[i].action);
  });
});

console.log('\n[5] 单节车 face 方向与倒退');
test('长度 1 的车前进后 face 自动延续；把同一轮改成倒退则按反方向重算', () => {
  const doc = E.createDocument({
    switches: { S1: 'main', S2: 'main' },
    trainLen: { A: 1, B: 1 },
    initial: { A: { cells: ['N1'], face: 'N2' }, B: { cells: ['M2'], face: 'E' } }
  });
  E.appendStep(doc, { A: 'go', B: 'hold' });
  assert.deepStrictEqual(doc.frames[1].trains.A.cells, ['N2']);
  assert.strictEqual(doc.frames[1].trains.A.face, 'E'); // N2 进入后前方唯一续接 E
  // 把第 1 轮指令改为倒退：从 N1 朝 face(N2) 的反方向 W 退一步
  E.setRoundCommand(doc, 1, 'A', 'back');
  assert.deepStrictEqual(doc.frames[1].trains.A.cells, ['W']);
  assert.strictEqual(doc.frames[1].trains.A.face, 'N1'); // 倒退后车头朝向不变，指向刚离开的 N1
});

console.log('\n========================================');
if (process.exitCode) {
  console.error('测试存在失败：' + passed + ' 项通过');
  process.exit(1);
} else {
  console.log('全部测试通过（' + passed + ' 个断言组 + 内置套件）');
}
