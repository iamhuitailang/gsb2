const { test } = require('node:test');
const assert = require('node:assert/strict');
const M = require('../js/model.js');

const find = (tree, label) => Object.values(tree.branches).find((b) => b.label === label);
const tagByLabel = (tree, label) =>
  Object.values(tree.branches)
    .flatMap((b) => b.tags)
    .find((t) => t.label === label);

test('验收场景：主枝10，子枝在4/7，挂牌在3/8，离根5处切', () => {
  const tree = M.createDemoTree();
  const trunk = find(tree, '主干');
  const b4 = find(tree, '子枝·4');
  const b7 = find(tree, '子枝·7');
  const t3 = tagByLabel(tree, '牌·3');
  const t8 = tagByLabel(tree, '牌·8');

  const cut = M.makeCut({ branchId: trunk.id, ratio: 0.5 }); // 离根 5
  const r = M.evaluate(tree, [cut]);

  // 保留 4 处子枝，去掉 7 处子枝
  assert.equal(r.removedBranchIds.has(b4.id), false, '接在4的子枝应保留');
  assert.equal(r.removedBranchIds.has(b7.id), true, '接在7的子枝应去除');

  // 保留 3 处挂牌，去掉 8 处挂牌
  assert.equal(r.removedTagIds.has(t3.id), false, '3处挂牌应保留');
  assert.equal(r.removedTagIds.has(t8.id), true, '8处挂牌应摘除');
  assert.deepEqual(r.retainedTags.map((t) => t.label), ['牌·3']);
  assert.deepEqual(r.removedTags.map((t) => t.label), ['牌·8']);

  // 主枝切口处还剩一半：比例 0.5、绝对长度 5
  const tip = r.retainedTips.find((t) => t.branchId === trunk.id);
  assert.equal(tip.ratio, 0.5);
  assert.equal(tip.remainingLength, 5);
  assert.equal(tip.originalLength, 10);

  // 剪口生效，且只算一次摘除
  assert.equal(r.status.get(cut.id).state, 'effective');
  const eff = r.effects.get(cut.id);
  assert.deepEqual(eff.tagIds, [t8.id]);
  assert.ok(eff.branchIds.includes(b7.id));
  assert.ok(!eff.branchIds.includes(b4.id));
});

test('剪口落在交点(比例0.4)：默认去掉交点子枝，勾选后保留', () => {
  const tree = M.createDemoTree();
  const trunk = find(tree, '主干');
  const b4 = find(tree, '子枝·4');

  const cutDefault = M.makeCut({ branchId: trunk.id, ratio: 0.4 });
  const r1 = M.evaluate(tree, [cutDefault]);
  assert.equal(r1.removedBranchIds.has(b4.id), true, '交点子枝默认去除');

  const cutKeep = M.makeCut({ branchId: trunk.id, ratio: 0.4, junction: { [b4.id]: true } });
  const r2 = M.evaluate(tree, [cutKeep]);
  assert.equal(r2.removedBranchIds.has(b4.id), false, '勾选保留后交点子枝应还在');
  const tip = r2.retainedTips.find((t) => t.branchId === trunk.id);
  assert.equal(tip.remainingLength, 4, '主枝切口处剩 4');
});

test('同一枝上更靠根的剪口覆盖后续剪口，被覆盖剪口不重复计挂牌', () => {
  const tree = M.createDemoTree();
  const trunk = find(tree, '主干');
  const t8 = tagByLabel(tree, '牌·8');

  const c1 = M.makeCut({ branchId: trunk.id, ratio: 0.5 });
  const c2 = M.makeCut({ branchId: trunk.id, ratio: 0.6 });
  const r = M.evaluate(tree, [c1, c2]);

  assert.equal(r.status.get(c1.id).state, 'effective');
  assert.equal(r.status.get(c2.id).state, 'covered');
  assert.equal(r.removedTagIds.size, 1);
  assert.deepEqual([...r.removedTagIds], [t8.id]);
  // 被覆盖剪口自身的效果为空——不重复计数
  assert.deepEqual(r.effects.get(c2.id).tagIds, []);
});

test('剪口所属枝已被祖先剪口整枝删除时判为 blocked', () => {
  const tree = M.createMultiLevelTree();
  const trunk = find(tree, '主干');
  const g1 = find(tree, '孙枝·4-1');

  // 在主枝 0.4 切掉子枝·4 整棵子树（含孙枝）
  const c1 = M.makeCut({ branchId: trunk.id, ratio: 0.4 });
  const c2 = M.makeCut({ branchId: g1.id, ratio: 0.5 });
  const r = M.evaluate(tree, [c1, c2]);

  assert.equal(r.removedBranchIds.has(g1.id), true);
  assert.equal(r.status.get(c2.id).state, 'blocked');
  assert.equal(r.status.get(c2.id).reason, 'branch-removed');

  const { cut } = M.findRemovingCut(tree, [c1, c2], g1.id);
  assert.equal(cut.id, c1.id);
  assert.ok(M.branchPath(tree, g1.id).includes('孙枝·4-1'));
});

test('撤销整次提交 = 拿掉该批剪口后重算，长度/挂牌/交点选择全部恢复', () => {
  const tree = M.createDemoTree();
  const trunk = find(tree, '主干');
  const b4 = find(tree, '子枝·4');
  const b7 = find(tree, '子枝·7');

  const before = M.evaluate(tree, []);
  assert.equal(before.retainedTips.find((t) => t.branchId === trunk.id).remainingLength, 10);
  assert.equal(before.retainedTags.length, 2);

  // 提交一批：主枝 0.5 + 交点 0.4 保留子枝·4
  const batch = [
    M.makeCut({ branchId: trunk.id, ratio: 0.5 }),
    M.makeCut({ branchId: trunk.id, ratio: 0.4, junction: { [b4.id]: true } }),
  ];
  const committed = M.evaluate(tree, batch);
  assert.equal(committed.retainedTips.find((t) => t.branchId === trunk.id).remainingLength, 4);
  assert.equal(committed.removedBranchIds.has(b7.id), true);
  assert.equal(committed.removedBranchIds.has(b4.id), false);

  // 撤销（弹出整批后重算）——树数据从未被修改，结果与提交前完全一致
  const after = M.evaluate(tree, []);
  assert.deepEqual(after.removedBranchIds, new Set());
  assert.deepEqual(after.removedTagIds, new Set());
  assert.equal(after.retainedTips.find((t) => t.branchId === trunk.id).remainingLength, 10);
  assert.equal(after.retainedTags.length, 2);
});

test('inspectPlacement 能提前识别 blocked / covered / effective', () => {
  const tree = M.createMultiLevelTree();
  const trunk = find(tree, '主干');
  const g1 = find(tree, '孙枝·4-1');

  const existing = [M.makeCut({ branchId: trunk.id, ratio: 0.4 })];
  // 已有更靠根的剪口时，同枝更靠尖的落点已被截掉 → covered；更靠根则可生效
  assert.equal(M.inspectPlacement(tree, existing, trunk.id, 0.2).state, 'effective');
  assert.equal(M.inspectPlacement(tree, existing, trunk.id, 0.5).state, 'covered');
  assert.equal(M.inspectPlacement(tree, existing, g1.id, 0.5).state, 'blocked');

  const existing2 = [M.makeCut({ branchId: trunk.id, ratio: 0.5 })];
  assert.equal(M.inspectPlacement(tree, existing2, trunk.id, 0.8).state, 'covered');
});

test('多层分枝：隔代子树与挂牌随祖先剪口一起去除', () => {
  const tree = M.createMultiLevelTree();
  const trunk = find(tree, '主干');
  const b7 = find(tree, '子枝·7');
  const g2 = find(tree, '孙枝·7-1');
  const grandTag = tagByLabel(tree, '牌·孙'); // 挂在孙枝·4-1
  const t7 = tagByLabel(tree, '牌·7枝');

  // 在主枝 0.7 交点处切，去掉子枝·7 及其孙枝与挂牌
  const cut = M.makeCut({ branchId: trunk.id, ratio: 0.7 });
  const r = M.evaluate(tree, [cut]);
  assert.ok(r.removedBranchIds.has(b7.id));
  assert.ok(r.removedBranchIds.has(g2.id));
  assert.ok(r.removedTagIds.has(t7.id));
  // 另一侧的孙枝与挂牌保留
  assert.equal(r.removedTagIds.has(grandTag.id), false);
});

test('切面上的挂牌(比例==剪口比例)保留，切面以外的挂牌摘除', () => {
  // 用模型自带工厂现搭一棵小树
  const trunk = M.makeBranch({ label: 'T', length: 10 });
  trunk.tags.push(M.makeTag({ label: 'at-cut', ratio: 0.6 }));
  trunk.tags.push(M.makeTag({ label: 'after', ratio: 0.61 }));
  const t = { rootId: trunk.id, branches: { [trunk.id]: trunk } };
  const r = M.evaluate(t, [M.makeCut({ branchId: trunk.id, ratio: 0.6 })]);
  assert.equal(r.removedTags.some((x) => x.label === 'after'), true);
  assert.equal(r.retainedTags.some((x) => x.label === 'at-cut'), true);
});
