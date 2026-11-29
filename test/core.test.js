const test = require('node:test');
const assert = require('node:assert/strict');

const seed = require('../js/seed.js');
const C = require('../js/core.js');

function fresh() {
  return C.createInitialState(seed);
}

// ---------- 需求 1：预置分区、共享材料、按分区独立的状态与批注 ----------
test('预置三处分区，材料可跨分区共享且审核状态互不影响', () => {
  const s = fresh();
  assert.equal(s.zones.length, 3);

  // M-001 同时属于三个分区
  for (const zid of ['z-prelude', 'z-main', 'z-temp']) {
    assert.ok(C.isMember(s, zid, 'M-001'), `M-001 应属于 ${zid}`);
  }

  const prelude = C.getRecord(s, 'z-prelude', 'M-001');
  const main = C.getRecord(s, 'z-main', 'M-001');
  assert.equal(prelude.status, 'approved');
  assert.equal(main.status, 'pending');
  assert.notEqual(prelude.annotation, main.annotation);

  // 修改一个分区的记录不影响另一个分区
  const next = C.updateRecord(s, 'z-main', 'M-001', { status: 'approved', annotation: '主展区单独通过' }, '2026-11-30T00:00:00.000Z');
  assert.equal(C.getRecord(next, 'z-main', 'M-001').status, 'approved');
  assert.equal(C.getRecord(next, 'z-prelude', 'M-001').status, 'approved');
  assert.equal(C.getRecord(next, 'z-temp', 'M-001').status, 'unreviewed');
  assert.equal(C.getRecord(s, 'z-main', 'M-001').status, 'pending', '原状态不被原地修改');
});

test('可见行只包含本分区成员，并遵守状态与关键字筛选', () => {
  const s = fresh();
  const pane = { zoneId: 'z-main', filter: { status: 'all', q: '' } };
  assert.deepEqual(
    C.visibleRows(s, pane).map((r) => r.materialId),
    s.memberships['z-main']
  );
  // M-005 不属于主展区，任何筛选下都不应出现
  pane.filter.q = '年画';
  assert.equal(C.visibleRows(s, pane).length, 0);
  pane.filter.q = '';
  pane.filter.status = 'approved';
  assert.deepEqual(C.visibleRows(s, pane).map((r) => r.materialId), ['M-003']);
});

// ---------- 需求 2：双栏独立筛选、锁定同材料、保留焦点 ----------
test('两栏视图状态独立：一边筛选/切分区不改变另一边', () => {
  const s = fresh();
  const [left, right] = s.panes;
  assert.equal(left.zoneId, 'z-prelude');
  assert.equal(right.zoneId, 'z-main');
  assert.equal(left.selectedMaterialId, 'M-001');
  assert.equal(right.selectedMaterialId, 'M-001');

  // 模拟左栏筛选：只影响左栏视图状态，右栏原样
  left.filter.status = 'approved';
  const leftRows = C.visibleRows(s, left);
  const rightRows = C.visibleRows(s, right);
  assert.deepEqual(leftRows.map((r) => r.materialId), ['M-001']);
  assert.equal(rightRows.length, s.memberships['z-main'].length);
  assert.equal(right.filter.status, 'all');

  // 焦点材料 id 在左栏筛选后仍然保留（即便不在可见列表中）
  const reconciled = C.reconcileSelection(s, left);
  assert.equal(reconciled.selectedMaterialId, 'M-001');
});

test('锁定同材料后，另一栏焦点跟随；被筛选隐藏时锁定不丢失', () => {
  const s = fresh();
  // 模拟 app.js 的锁定动作
  s.panes[0].locked = true;
  s.panes[0].lockedMaterialId = 'M-004';
  s.panes[0].selectedMaterialId = 'M-004';
  s.panes[1].selectedMaterialId = 'M-004';

  // 右栏切到临展区（M-004 不在临展区）：锁定材料不被静默替换，给出回退选择
  const pane = s.panes[1];
  pane.zoneId = 'z-temp';
  const stillMember = C.isMember(s, 'z-temp', 'M-004');
  assert.equal(stillMember, false);
  const fallback = C.reconcileSelection(s, pane);
  assert.ok(fallback.rows.every((r) => r.materialId !== 'M-004'));
  assert.equal(s.panes[0].lockedMaterialId, 'M-004', '左栏锁定不受右栏切分区影响');

  // 右栏加筛选只影响右栏可见行
  pane.filter.status = 'approved';
  assert.deepEqual(C.visibleRows(s, pane).map((r) => r.materialId), ['M-006']);
  assert.equal(C.visibleRows(s, s.panes[0]).length, s.memberships['z-prelude'].length);
});

// ---------- 需求 3：批量确认预览、合法/失效分类、部分失败不影响其余 ----------
test('批量计划按分区列出更新项，移出分区的材料成为失效项且不阻断其他项', () => {
  let s = fresh();
  const keys = [
    C.recKey('z-main', 'M-001'), // pending → 将变化
    C.recKey('z-main', 'M-002'), // unreviewed → 将变化
    C.recKey('z-prelude', 'M-001'), // 已 approved → 合法但无变化
  ];

  let plan = C.buildBatchPlan(s, keys);
  assert.equal(plan.counts.total, 3);
  assert.equal(plan.counts.valid, 3);
  assert.equal(plan.counts.changing, 2);
  assert.equal(plan.counts.unchanged, 1);
  assert.equal(plan.counts.invalid, 0);
  assert.deepEqual(plan.validGroups.map((g) => g.zoneId), ['z-main', 'z-prelude']);

  // 把其中一张材料移出分区后再做同样的批量
  s = C.removeMembership(s, 'z-main', 'M-002');
  plan = C.buildBatchPlan(s, keys);
  assert.equal(plan.counts.valid, 2);
  assert.equal(plan.counts.invalid, 1);
  assert.equal(plan.invalid[0].materialId, 'M-002');
  assert.equal(plan.invalid[0].reasonText, '材料已被移出该分区');

  // 执行后只有合法项被更新，失效项对应记录保持原状（记录本身保留）
  const { state: applied, updated } = C.applyBatchPlan(s, plan, '2026-11-30T00:00:00.000Z');
  assert.deepEqual(updated.sort(), [C.recKey('z-main', 'M-001'), C.recKey('z-prelude', 'M-001')]);
  assert.equal(C.getRecord(applied, 'z-main', 'M-001').status, 'approved');
  assert.equal(C.getRecord(applied, 'z-main', 'M-002').status, 'unreviewed');
  assert.ok(!C.isMember(applied, 'z-main', 'M-002'), '成员关系仍为移出状态');
});

// ---------- 需求 4：导入旧进度，同材料跨分区正确匹配，无法定位则挂起 ----------
test('导入旧进度：同材料不同分区分别匹配，四类异常进入挂起队列', () => {
  const s = fresh();
  const payload = [
    { zoneName: '主展区·盛世华章', materialCode: 'M-001', status: '已通过', annotation: '主展区通过' },
    { zoneName: '临展区·民俗记忆', materialCode: 'M-001', status: '通过', annotation: '临展区独立批注' },
    { zoneName: '户外互动区', materialCode: 'M-001', status: '已通过', annotation: '分区不存在' },
    { zoneName: '主展区·盛世华章', materialCode: 'M-099', status: '待审核', annotation: '材料不存在' },
    { zoneName: '主展区·盛世华章', materialCode: 'M-005', status: '需修改', annotation: '已移出主展区' },
    { zoneName: '临展区·民俗记忆', materialCode: 'M-002', status: '待定', annotation: '状态非法' },
  ];
  const entries = C.parseImportPayload(payload);
  assert.equal(entries.length, 6);

  const preview = C.buildImportPreview(s, entries);
  assert.equal(preview.appliedCount, 2);
  assert.equal(preview.suspendedCount, 4);
  assert.deepEqual(
    preview.results.filter((r) => r.outcome === 'suspended').map((r) => r.reason),
    ['zone_not_found', 'material_not_found', 'not_in_zone', 'bad_status']
  );

  const { state: next, suspended } = C.applyImportResolution(s, preview, '2026-11-30T00:00:00.000Z');
  // 同一张 M-001 在两个分区各自落位
  assert.equal(C.getRecord(next, 'z-main', 'M-001').status, 'approved');
  assert.equal(C.getRecord(next, 'z-main', 'M-001').annotation, '主展区通过');
  assert.equal(C.getRecord(next, 'z-temp', 'M-001').status, 'approved');
  assert.equal(C.getRecord(next, 'z-temp', 'M-001').annotation, '临展区独立批注');
  // 序厅的同名材料记录不受导入影响
  assert.equal(C.getRecord(next, 'z-prelude', 'M-001').annotation, seed.records['z-prelude__M-001'].annotation);
  assert.equal(next.suspended.length, 4);
  assert.equal(suspended[0].id.startsWith('imp-'), true);

  // 挂起条目人工挂载：M-005 改挂到它仍在的序厅
  const notInZoneItem = next.suspended.find((x) => x.reason === 'not_in_zone');
  const fixed = C.resolveSuspended(next, notInZoneItem.id, { zoneId: 'z-prelude', materialId: 'M-005' }, '2026-11-30T01:00:00.000Z');
  assert.ok(fixed.state, '挂载应成功');
  assert.equal(C.getRecord(fixed.state, 'z-prelude', 'M-005').status, 'needs_changes');
  assert.equal(fixed.state.suspended.some((x) => x.id === notInZoneItem.id), false);

  // 挂到不含该材料的分区仍被拒绝
  const bad = C.resolveSuspended(next, notInZoneItem.id, { zoneId: 'z-main', materialId: 'M-005' }, '2026-11-30T01:00:00.000Z');
  assert.ok(bad.error);
});

test('兼容当前导出格式与中文字段别名', () => {
  const s = fresh();
  const exported = C.buildExport(s, '2026-11-30T00:00:00.000Z');
  assert.ok(Array.isArray(exported.zones) && exported.zones.length === 3);
  // 导出可被再次解析（往返）
  const entries = C.parseImportPayload(JSON.stringify(exported));
  assert.equal(entries.length, Object.keys(seed.memberships).reduce((n, z) => n + seed.memberships[z].length, 0));
  const preview = C.buildImportPreview(s, entries);
  assert.equal(preview.suspendedCount, 0);
});

// ---------- 需求 5：单边通过样例 + 刷新持久化语义 + 按实际分区导出 ----------
test('共享材料单边通过：另一边审核不被串改，且导出按实际分区列出', () => {
  const s = fresh();
  // 种子数据里 M-001 在序厅已通过、主展区待审核
  assert.equal(C.getRecord(s, 'z-prelude', 'M-001').status, 'approved');
  assert.equal(C.getRecord(s, 'z-main', 'M-001').status, 'pending');

  // 在主展区单独确认通过，序厅批注与状态保持
  const next = C.updateRecord(s, 'z-main', 'M-001', { status: 'approved' }, '2026-11-30T00:00:00.000Z');
  const exported = C.buildExport(next, '2026-11-30T00:00:00.000Z');
  const prelude = exported.zones.find((z) => z.zoneId === 'z-prelude');
  const main = exported.zones.find((z) => z.zoneId === 'z-main');
  const p1 = prelude.items.find((i) => i.materialId === 'M-001');
  const m1 = main.items.find((i) => i.materialId === 'M-001');
  assert.equal(p1.status, 'approved');
  assert.equal(m1.status, 'approved');
  assert.notEqual(p1.annotation, m1.annotation, '两个分区的批注各自保留');

  // 已移出分区的材料不出现在该分区导出中（按实际在展情况列出）
  const removed = C.removeMembership(next, 'z-main', 'M-002');
  const reExport = C.buildExport(removed, '2026-11-30T00:00:00.000Z');
  const mainAgain = reExport.zones.find((z) => z.zoneId === 'z-main');
  assert.equal(mainAgain.items.some((i) => i.materialId === 'M-002'), false);
  const temp = reExport.zones.find((z) => z.zoneId === 'z-temp');
  assert.ok(temp.items.some((i) => i.materialId === 'M-002'), '仍在临展区则照常导出');

  // 每个导出条目都带中文状态名，便于旧系统/人工阅读
  assert.ok(mainAgain.items.every((i) => typeof i.statusLabel === 'string' && i.statusLabel.length));
});

test('持久化状态包含视图状态，可完整序列化/还原（模拟刷新）', () => {
  const s = fresh();
  s.panes[0].filter = { status: 'pending', q: '青铜' };
  s.panes[0].locked = true;
  s.panes[0].lockedMaterialId = 'M-001';
  s.panes[1].zoneId = 'z-temp';
  const roundTrip = JSON.parse(JSON.stringify(s)); // localStorage 存取等价
  assert.deepEqual(roundTrip.panes, s.panes);
  assert.deepEqual(roundTrip.records, s.records);
  // 还原后视图仍能正确计算：pending + 关键字「青铜」无命中，但锁定焦点 id 仍保留
  assert.deepEqual(C.visibleRows(roundTrip, roundTrip.panes[0]).map((r) => r.materialId), []);
  assert.equal(roundTrip.panes[0].lockedMaterialId, 'M-001');
});
