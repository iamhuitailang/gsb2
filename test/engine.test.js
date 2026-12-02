const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../engine.js');

test('示例数据满足需求5：甲1/2/3，乙外两笔=2/3，缺1，中间候选', () => {
  const s = E.createSample();
  const jia = E.readingsOnArm(s, 'L-jia#1').filter(r => r.kind === 'ring');
  assert.equal(jia.length, 3);
  assert.deepEqual(jia.map(r => r.id), ['r-j1', 'r-j2', 'r-j3']);
  const ym1 = E.getReading(s, 'r-ym1');
  assert.equal(ym1.kind, 'missing');
  assert.equal(ym1.expectRing, 1);
  assert.ok(E.getReading(s, 'r-yc'));
  assert.equal(E.ringNoOf(s, 'r-y3'), 3);
  assert.equal(E.ringNoOf(s, 'r-j3'), 3);
  const lk3 = E.getLink(s, 'lk-y3');
  assert.equal(lk3.status, 'confirmed');
});

test('加入中间候选后，对甲线恰有 1、2 两个合理对应，第3圈锚点不被占用', () => {
  const s = E.createSample();
  const res = E.enumerateOptions(s, 'r-yc', 'L-jia#1', 10);
  assert.equal(res.feasible.length, 2);
  assert.deepEqual(res.feasible.map(o => o.ringNo).sort(), [1, 2]);
  assert.ok(res.forced.some(f => f.linkId === 'lk-y3'));
  const j3 = res.options.find(o => o.target.id === 'r-j3');
  assert.equal(j3.feasible, false);
  assert.equal(j3.forcedToThis, true);
});

test('修正候选距离后合理对应数变化：移近第1圈则只剩圈1', () => {
  const s = E.createSample();
  E.getReading(s, 'r-yc').r = 15.0; // 修正量线读数
  const res = E.enumerateOptions(s, 'r-yc', 'L-jia#1', 10);
  assert.deepEqual(res.feasible.map(o => o.ringNo), [1]);
});

test('交叉配对被检出，且两条人工标记都保留', () => {
  const s = E.createSample();
  s.links.push({ id: 't-x1', a: 'r-yc', b: 'r-j2', status: 'candidate' });
  s.links.push({ id: 't-x2', a: 'r-y2', b: 'r-j1', status: 'candidate' });
  const conflicts = E.findCrossingConflicts(s);
  assert.ok(conflicts.some(c => c.linkIds.includes('t-x1') && c.linkIds.includes('t-x2')));
  // 引擎只报告，不删除任何人工标记
  assert.ok(E.getLink(s, 't-x1'));
  assert.ok(E.getLink(s, 't-x2'));
});

test('序列化往返保留未判定候选与候选连线', () => {
  const s = E.createSample();
  const restored = JSON.parse(JSON.stringify(s));
  assert.ok(E.getReading(restored, 'r-yc'));
  const lk2 = E.getLink(restored, 'lk-y2');
  assert.equal(lk2.status, 'candidate');
  assert.equal(restored.links.length, s.links.length);
});

test('修正乙线补连候选后，diff 只报第1圈变化、第3圈不动', () => {
  const before = E.createDemoStart();
  const after = E.clone(before);
  after.readings.push({ id: 'r-yc', lineId: 'L-yi', side: 1, kind: 'ring', r: 19.5 });
  after.links.push({ id: 'lk-yc1', a: 'r-yc', b: 'r-j1', status: 'confirmed' });
  const d = E.diffStates(before, after);
  assert.ok(d.ringChanges.some(c => c.ringNo === 1 && c.type === 'ring-changed'));
  assert.ok(!d.ringChanges.some(c => c.ringNo === 3));
});

test('反向量线半径方向对应到正确圈号', () => {
  const s = E.createSample();
  assert.equal(E.ringNoOf(s, 'r-bm1'), 1);
  assert.equal(E.ringNoOf(s, 'r-bm2'), 2);
  // 横排对齐：丙反向臂的槽位映射
  const al = E.bestAlignment(s, 'L-bing#-1', 'L-jia#1');
  assert.equal(al.mapping['r-bm1'].ringNo, 1);
  assert.equal(al.mapping['r-bm2'].ringNo, 2);
});

test('验收自检全部通过', () => {
  const s = E.createSample();
  const checks = E.runAcceptanceChecks(s);
  const failed = checks.filter(c => !c.pass);
  assert.equal(failed.length, 0, failed.map(c => c.id + ': ' + c.detail).join('\n'));
});
