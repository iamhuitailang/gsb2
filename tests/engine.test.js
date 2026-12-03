const { test } = require('node:test');
const assert = require('node:assert/strict');
const E = require('../js/engine.js');

function fresh() {
  return E.createInitialState();
}

function teamAnalysis(analysis, teamId) {
  return analysis.schemes[teamId];
}

test('固定样例: 默认两笔配对, 且存在可查看的替代配对方案', () => {
  const s = fresh();
  const a = E.recompute(s);
  const demoEdges = a.freeEdges.filter((e) => e.teamId === 'demo').map((e) => e.key).sort();
  // A1-B2 时间差 0.5 > 容差 0.25, 合法候选边为 3 条; 交叉方案经 A2-B1 仍可存在
  assert.deepEqual(demoEdges, [
    'rec-demo-A-1|rec-demo-B-1',
    'rec-demo-A-2|rec-demo-B-1',
    'rec-demo-A-2|rec-demo-B-2',
  ]);
  const schemes = teamAnalysis(a, 'demo').list;
  // 最大配对数为 2; 默认方案为顺序配, 总差 0.3
  const best = schemes[0];
  assert.equal(best.cardinality, 2);
  assert.deepEqual(best.edgeKeys, [
    'rec-demo-A-1|rec-demo-B-1',
    'rec-demo-A-2|rec-demo-B-2',
  ]);
  assert.equal(best.totalDt, 0.3);
  // 存在可查看的替代方案: 只用 A2-B1 的单配对方案, 它把 A1、B2 留成缺笔
  const alt = schemes.find((x) =>
    x.cardinality === 1 && x.edgeKeys.includes('rec-demo-A-2|rec-demo-B-1'));
  assert.ok(alt, '必须能看到含 A2-B1 的替代方案及其差别');
  assert.deepEqual(alt.unmatchedIds.sort(), ['rec-demo-A-1', 'rec-demo-B-2']);
  // 方案按配对数优先排序, 默认两配对方案排在任何单配对方案之前
  assert.ok(schemes.findIndex((x) => x.signature === best.signature) === 0);
});

test('固定样例: 锁定后再更正一笔到 13s, 原配对冻结进复核, 不允许换对象掩盖缺笔', () => {
  const s = fresh();
  // 人工锁定默认两笔
  E.lockPair(s, 'rec-demo-A-1', 'rec-demo-B-1');
  E.lockPair(s, 'rec-demo-A-2', 'rec-demo-B-2');

  // 把 A1 从 12.0 更正到 13.0
  E.correctRecord(s, 'rec-demo-A-1', 13.0, '手记早了');

  const a = E.recompute(s);

  // 1) 原锁定配对 A1-B1 原样保留在复核池, 原因是容差
  assert.equal(a.reviewPairs.length, 1);
  const rv = a.reviewPairs[0];
  assert.equal(rv.key, 'rec-demo-A-1|rec-demo-B-1');
  assert.equal(rv.reason, 'tolerance');
  assert.match(rv.detail, /0\.80/);
  assert.equal(rv.decision.locked, true);

  // 2) B1 没有被悄悄改配给 A2: 有效绑定配对只剩 A2-B2
  const bindingKeys = a.bindingPairs.map((p) => p.key).sort();
  assert.deepEqual(bindingKeys, ['rec-demo-A-2|rec-demo-B-2']);
  const freeEdgeKeys = a.freeEdges.map((e) => e.key);
  assert.ok(!freeEdgeKeys.includes('rec-demo-A-2|rec-demo-B-1'),
    '复核中的 B1 不得参与自由配对, 不能用 A2-B1 掩盖缺笔');
  assert.ok(!freeEdgeKeys.includes('rec-demo-A-1|rec-demo-B-2'),
    '复核中的 A1 同样不得参与自由配对');

  // 3) A1、B1 冻结在复核池中显式可见, 缺笔不会消失, 也不出现在自由未配对池里被重新撮合
  const impact = E.impactOfChanges(s, a);
  assert.equal(impact.review[0].key, 'rec-demo-A-1|rec-demo-B-1');
  assert.ok(!impact.unmatched.some((u) => u.recId === 'rec-demo-A-1'),
    '复核冻结的记录不得再作为自由记录被撮合');
  assert.ok(!impact.unmatched.some((u) => u.recId === 'rec-demo-B-1'));
  assert.equal(impact.affectedLaps[0].from, 12.0);
  assert.equal(impact.affectedLaps[0].to, 13.0);

  // 4) 圈数视图中复核圈带 review 标记, 仍可追到原始两笔记录
  const laps = E.computeLaps(s, a);
  const reviewLap = laps.find((l) => l.status === 'review');
  assert.ok(reviewLap);
  assert.equal(reviewLap.a.recId, 'rec-demo-A-1');
  assert.equal(reviewLap.b.recId, 'rec-demo-B-1');
});

test('已确认配对即使失效也保持原决定并要求复核', () => {
  const s = fresh();
  E.confirmPair(s, E.pairKey('rec-demo-A-1', 'rec-demo-B-1'));
  E.correctRecord(s, 'rec-demo-B-1', 14.0, '复核测试');
  const a = E.recompute(s);
  assert.equal(a.reviewPairs.length, 1);
  assert.equal(a.reviewPairs[0].key, 'rec-demo-A-1|rec-demo-B-1');
  assert.equal(a.reviewPairs[0].decision.confirmed, true);
  // 释放前不可重新配对
  assert.ok(!a.freeEdges.some((e) => e.aId === 'rec-demo-A-1' || e.bId === 'rec-demo-B-1'));
});

test('复核可人工保留或释放; 释放后记录才回到自由池', () => {
  const s = fresh();
  E.lockPair(s, 'rec-demo-A-1', 'rec-demo-B-1');
  E.lockPair(s, 'rec-demo-A-2', 'rec-demo-B-2');
  E.correctRecord(s, 'rec-demo-A-1', 13.0, '手记早了');
  const key = E.pairKey('rec-demo-A-1', 'rec-demo-B-1');

  E.resolveReview(s, key, 'reaffirm', '确认按原记录处理');
  let a = E.recompute(s);
  assert.equal(a.reviewPairs.length, 1);
  assert.equal(a.reviewPairs[0].decision.reviewNote.kept, true);

  E.resolveReview(s, key, 'release', '同意作废重配');
  a = E.recompute(s);
  assert.equal(a.reviewPairs.length, 0);
  // A1(13.0) 与 B1(12.2) 时间差 0.8 仍超容差; A2/B2 被另一笔锁定占用, 故暂无新边, A1/B1 列为缺笔
  assert.deepEqual(a.unmatched.filter((r) => r.teamId === 'demo').map((r) => r.id).sort(),
    ['rec-demo-A-1', 'rec-demo-B-1']);

  // 再解除另一笔锁定后, B1 与 A2 的候选边出现(时间差 0.2, 次序差 1); 默认仍选时间差更小的 A2-B2
  E.unlockPair(s, 'rec-demo-A-2|rec-demo-B-2');
  a = E.recompute(s);
  assert.ok(a.freeEdges.some((e) => e.key === 'rec-demo-A-2|rec-demo-B-1'));
  let demoDefault = a.defaultPairs.filter((p) => p.teamId === 'demo').map((p) => p.key);
  assert.deepEqual(demoDefault, ['rec-demo-A-2|rec-demo-B-2']);

  // 人工锁定 A2-B1 后, 缺笔转为 A1 与 B2 —— 换对象必须是显式人工动作, 不会自动发生
  E.lockPair(s, 'rec-demo-A-2', 'rec-demo-B-1');
  a = E.recompute(s);
  demoDefault = a.bindingPairs.filter((p) => p.teamId === 'demo').map((p) => p.key);
  assert.deepEqual(demoDefault, ['rec-demo-A-2|rec-demo-B-1']);
  assert.deepEqual(a.unmatched.filter((r) => r.teamId === 'demo').map((r) => r.id).sort(),
    ['rec-demo-A-1', 'rec-demo-B-2']);
});

test('同队短时间连过两次: 配对只在位置序差 <=1 时成立', () => {
  const s = fresh();
  const red = s.records.filter((r) => r.teamId === 'red');
  const a1 = red.find((r) => r.id === 'rec-red-A-1'); // pos1 10.0
  const b3 = red.find((r) => r.id === 'rec-red-B-3'); // pos3 32.2
  assert.equal(a1.pos, 1);
  assert.equal(b3.pos, 3); // 乙点记录 10.1, 20.0, 32.2 序位为 3
  const v = E.validatePair(a1, b3, s.tolerance);
  // 位置序差 2, 即使忽略时间也不允许配对
  assert.equal(v.ok, false);
  assert.equal(v.reason, 'position');
});

test('一笔记录只能参与一个配对（匹配枚举保证）', () => {
  const s = fresh();
  const a = E.recompute(s);
  for (const scheme of a.schemes.demo.list) {
    const ids = new Set();
    for (const k of scheme.edgeKeys) {
      for (const id of k.split('|')) {
        assert.ok(!ids.has(id), '同一方案里记录被重复使用: ' + id);
        ids.add(id);
      }
    }
  }
});

test('未配对记录显式列出（红队乙点 90.3 缺甲点对应）', () => {
  const s = fresh();
  const a = E.recompute(s);
  const redUnmatched = a.unmatched.filter((r) => r.teamId === 'red').map((r) => r.id);
  assert.deepEqual(redUnmatched, ['rec-red-B-8']);
});

test('圈数按已确认/有效配对计算, 每圈可追到两笔记录', () => {
  const s = fresh();
  const a = E.recompute(s);
  const laps = E.computeLaps(s, a);
  const demoLaps = laps.filter((l) => l.teamId === 'demo');
  assert.equal(demoLaps.length, 2);
  assert.equal(demoLaps[0].lapNo, 1);
  assert.equal(demoLaps[0].a.recId, 'rec-demo-A-1');
  assert.equal(demoLaps[0].b.recId, 'rec-demo-B-1');
  assert.equal(demoLaps[1].lapNo, 2);
  assert.equal(demoLaps[1].a.recId, 'rec-demo-A-2');
  assert.equal(demoLaps[1].b.recId, 'rec-demo-B-2');
});

test('交接时间更正: 受影响的圈与跑者被列出', () => {
  const s = fresh();
  // 红队 h1: 30.0 r1->r2。改为 15.0 后, 20.0 附近的圈(红队第2圈)归属从 r1 变 r2
  E.correctHandover(s, 'red-h1', 15.0, '交接记晚了');
  const a = E.recompute(s);
  const impact = E.impactOfChanges(s, a);
  const hit = impact.affectedRunners.find((x) => x.handoverId === 'red-h1');
  assert.ok(hit, '应报告跑者归属变化');
  assert.equal(hit.lapNo, 2);
  assert.equal(hit.fromRunner, '红-甲');
  assert.equal(hit.toRunner, '红-乙');
  // 撤销更正后恢复
  E.undoHandoverCorrection(s, 'red-h1');
  const a2 = E.recompute(s);
  assert.equal(E.impactOfChanges(s, a2).affectedRunners.length, 0);
});

test('过线时间更正可撤销, 撤销后复核项消失', () => {
  const s = fresh();
  E.lockPair(s, 'rec-demo-A-1', 'rec-demo-B-1');
  E.correctRecord(s, 'rec-demo-A-1', 13.0, '手记早了');
  assert.equal(E.recompute(s).reviewPairs.length, 1);
  E.undoRecordCorrection(s, 'rec-demo-A-1');
  const a = E.recompute(s);
  assert.equal(a.reviewPairs.length, 0);
  const r = s.records.find((x) => x.id === 'rec-demo-A-1');
  assert.equal(r.correction, null);
  assert.equal(r.time, 12.0);
});

test('确认版快照: 每圈含两笔记录, 导入校验失败时报错', () => {
  const s = fresh();
  E.lockPair(s, 'rec-demo-A-1', 'rec-demo-B-1');
  const snap = E.buildSnapshot(s, '供复核');
  assert.equal(snap.type, 'relay-confirm-snapshot');
  for (const lap of snap.laps) {
    if (lap.status === 'ok') {
      assert.ok(lap.a && lap.b, '确认版每一圈必须能追到两笔记录');
    }
  }
  assert.throws(() => E.validateSnapshot({ foo: 1 }));
  assert.doesNotThrow(() => E.validateSnapshot(snap));
});

test('容差调整后失效的锁定进入复核, 生效配对不被重配', () => {
  const s = fresh();
  E.lockPair(s, 'rec-demo-A-2', 'rec-demo-B-2'); // dt=0.1
  E.setTolerance(s, 0.05);
  const a = E.recompute(s);
  assert.equal(a.reviewPairs.length, 1);
  assert.equal(a.reviewPairs[0].key, 'rec-demo-A-2|rec-demo-B-2');
  assert.ok(!a.freeEdges.some((e) =>
    e.aId === 'rec-demo-A-2' || e.bId === 'rec-demo-B-2'));
});

test('采用替代方案只动未确认的锁定, 确认过的决定不受影响', () => {
  const s = fresh();
  E.confirmPair(s, E.pairKey('rec-demo-A-1', 'rec-demo-B-1'));
  E.lockPair(s, 'rec-demo-A-2', 'rec-demo-B-2');
  const crossSig = [
    'rec-demo-A-1|rec-demo-B-2',
    'rec-demo-A-2|rec-demo-B-1',
  ].sort().join('||');
  // A1-B1 已确认, 交叉方案与之冲突 => 采用时校验会失败(边不成立/记录被占用)
  assert.throws(() => E.adoptScheme(s, 'demo', crossSig), /不能锁定|不存在|已失效/);
});

test('蓝队同形多方案区域: 默认顺序配, 可锁定交叉配且不会抢记录', () => {
  const s = fresh();
  const a = E.recompute(s);
  const blue = teamAnalysis(a, 'blue');
  assert.deepEqual(blue.list[0].edgeKeys.filter((k) => k.includes('blue-A-1') || k.includes('blue-A-2')),
    ['rec-blue-A-1|rec-blue-B-1', 'rec-blue-A-2|rec-blue-B-2']);
  E.lockPair(s, 'rec-blue-A-1', 'rec-blue-B-2');
  const a2 = E.recompute(s);
  // A1-B2 被锁定后, A2-B2 与 A1-B1 都不能再出现
  assert.ok(!a2.freeEdges.some((e) =>
    e.key === 'rec-blue-A-2|rec-blue-B-2' || e.key === 'rec-blue-A-1|rec-blue-B-1'));
});
