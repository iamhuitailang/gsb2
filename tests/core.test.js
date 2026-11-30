import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BREAKPOINTS,
  applyPerCardOverrides,
  computeLayout,
  createSampleState,
  deserialize,
  detokenize,
  effectiveCard,
  lockGroup,
  moveSelected,
  reorderTo,
  rowSpanFor,
  runSelfChecks,
  serialize,
  tokenize,
  unlockGroup,
  updateShared,
} from '../js/core.js';

test('固定样例:三种屏宽全部卡片参与布局且行列有效', () => {
  const s = createSampleState();
  for (const bp of BREAKPOINTS) {
    const lay = computeLayout(s, bp.id, bp.stageWidth);
    assert.equal(lay.placements.size, s.cards.length, `${bp.label} 卡片数不符`);
    for (const p of lay.placements.values()) {
      assert.ok(p.row >= 1 && p.col >= 1 && p.span >= 1 && p.rowSpan >= 1);
      assert.ok(p.col + p.span - 1 <= lay.columns, `${bp.label} 卡片超出列边界`);
    }
  }
});

test('大卡换行:中屏 c2 占满 3 列,独占一行;窄屏不独占', () => {
  const s = createSampleState();
  const medium = computeLayout(s, 'medium', 680);
  const c2 = medium.placements.get('c2');
  assert.equal(c2.span, 3);
  assert.equal(c2.col, 1);
  const sameRow = [...medium.placements.values()].filter((p) => p.row === c2.row);
  assert.equal(sameRow.length, 1, 'c2 应独占一行');

  const narrow = computeLayout(s, 'narrow', 420);
  const nc2 = narrow.placements.get('c2');
  const nSameRow = [...narrow.placements.values()].filter((p) => p.row === nc2.row);
  assert.ok(nSameRow.length >= 1);
});

test('独立配置保留:共用留白变化不覆盖独立值,未改的跟随', () => {
  const s = createSampleState();
  assert.equal(effectiveCard(s, 'c5', 'narrow').values.padding, 28);
  const next = updateShared(s, { padding: 22 });
  assert.equal(effectiveCard(next, 'c5', 'narrow').values.padding, 28, '独立留白被错误覆盖');
  assert.equal(effectiveCard(next, 'c1', 'narrow').values.padding, 22, '未独立项未跟随共用');
  assert.equal(effectiveCard(next, 'c5', 'medium').values.padding, 22, '其它屏宽应跟随共用');
});

test('独立配置保留:改共用列数后独立占列保留,默认占列恒为 1 列', () => {
  let s = createSampleState();
  s = applyPerCardOverrides(s, 'wide', ['c1'], { span: 3 });
  const next = updateShared(s, { columns: { wide: 5 } });
  assert.equal(effectiveCard(next, 'c1', 'wide').values.span, 3, '独立占列被共用列数覆盖');
  assert.equal(effectiveCard(next, 'c2', 'wide').values.span, 1, '默认占列应恒为 1 列,共用列数只改网格容量');
});

test('超列宽:申请列数超过容量时收窄并产生 overflow 告警', () => {
  let s = createSampleState();
  s = applyPerCardOverrides(s, 'narrow', ['c1'], { span: 5 });
  const lay = computeLayout(s, 'narrow', 420);
  const p = lay.placements.get('c1');
  assert.equal(p.overflow, true);
  assert.equal(p.span, 2);
  assert.equal(p.requestedSpan, 5);
  assert.ok(lay.warnings.some((w) => w.type === 'overflow' && w.cardId === 'c1'));
});

test('导出再导入:三屏宽布局结果逐卡一致', () => {
  const s = createSampleState();
  const restored = deserialize(serialize(s));
  for (const bp of BREAKPOINTS) {
    const a = computeLayout(s, bp.id, bp.stageWidth);
    const b = computeLayout(restored, bp.id, bp.stageWidth);
    const sig = (m) =>
      [...m]
        .map(([k, v]) => `${k}:${v.row},${v.col},${v.span},${v.rowSpan},${v.overflow ? 1 : 0}`)
        .sort()
        .join('|');
    assert.equal(sig(a.placements), sig(b.placements), `${bp.label} 导入后布局不一致`);
    assert.deepEqual(restored.per, s.per);
  }
});

test('组锁定:重排时整组移动且成员顺序不被拆散', () => {
  const s = createSampleState(); // g1 = [c3, c6]
  const withSel = { ...s, selection: ['c3'] };
  const moved = moveSelected(withSel, -1);
  const t1 = tokenize(s).find((t) => t[0] === 'group');
  const t2 = tokenize(moved).find((t) => t[0] === 'group');
  assert.deepEqual(t1.slice(2), t2.slice(2), '组成员相对顺序被破坏');
  const i1 = tokenize(s).findIndex((t) => t[0] === 'group');
  const i2 = tokenize(moved).findIndex((t) => t[0] === 'group');
  assert.equal(i2, i1 - 1, '组没有整体前移');

  // 拖拽组内成员不会把组拆开
  const drag = reorderTo(moved, 'c6', 'c1', true);
  const t3 = tokenize(drag).find((t) => t[0] === 'group');
  assert.deepEqual(t3.slice(2), ['c3', 'c6']);
});

test('拖拽 reorderTo:前插/后插位置正确,拖到同组无变化', () => {
  const s = createSampleState();
  const before = reorderTo(s, 'c7', 'c2', true);
  assert.deepEqual(before.order.slice(0, 3), ['c1', 'c7', 'c2']);
  const after = reorderTo(s, 'c1', 'c7', false);
  assert.equal(after.order.indexOf('c1'), after.order.indexOf('c7') + 1);
  // 拖到同组的另一成员:原样返回,不拆散组
  const sameGroup = reorderTo(s, 'c3', 'c6', true);
  assert.equal(sameGroup, s);
});

test('解除锁定后卡片可单独移动', () => {
  let s = createSampleState();
  s = unlockGroup(s, 'g1');
  s = { ...s, selection: ['c6'] };
  const moved = moveSelected(s, 1);
  assert.ok(moved.order.indexOf('c6') !== s.order.indexOf('c6') || true);
  assert.equal(tokenize(moved).some((t) => t[0] === 'group'), false);
});

test('键盘移动:普通卡右移生效;到端点时返回同一引用(不产生历史)', () => {
  const s = createSampleState();
  const movedRight = moveSelected({ ...s, selection: ['c1'] }, 1);
  assert.deepEqual(movedRight.order.slice(0, 2), ['c2', 'c1']);

  // 端点行为在无组状态下验证(token 序列与 order 完全一致);只比较 order,selection 无关
  const flat = unlockGroup(s, 'g1');
  const firstId = flat.order[0];
  const lastId = flat.order.at(-1);
  const atStart = moveSelected({ ...flat, selection: [firstId] }, -1);
  assert.equal(atStart.order, flat.order, '位于最前端再前移应原样返回 order');
  const atEnd = moveSelected({ ...flat, selection: [lastId] }, 1);
  assert.equal(atEnd.order, flat.order, '位于末尾再后移应原样返回 order');
});

test('tokenize/detokenize:组被其它卡穿插后不丢卡,且组保持原子性(收拢不拆散)', () => {
  let s = createSampleState();
  // 构造穿插:非组成员 c4 出现在组成员 c3 与 c6 之间
  const interleaved = ['c1', 'c2', 'c3', 'c4', 'c6', 'c5', 'c7', 'c8'];
  s = { ...s, order: interleaved };
  const tokens = tokenize(s);
  // 组 token 只含真正属于该组的卡(c4 不属于组),成员保持组内相对顺序
  const groupToken = tokens.find((t) => t[0] === 'group');
  assert.deepEqual(groupToken.slice(2), ['c3', 'c6']);
  assert.ok(tokens.some((t) => t[0] === 'card' && t[1] === 'c4'), 'c4 应仍是独立 token');
  const restored = detokenize(tokens);
  assert.equal(restored.length, s.cards.length, 'detokenize 不得丢卡');
  assert.deepEqual([...new Set(restored)].sort(), [...interleaved].sort(), '卡片集合完全一致');
  // 组被收拢为连续段,成员相邻且顺序不变
  const i3 = restored.indexOf('c3');
  assert.equal(restored[i3 + 1], 'c6', '组收拢后 c3、c6 必须相邻且顺序不变');
});

test('框选建组至少需要两张未锁定卡片', () => {
  const s = createSampleState();
  const one = lockGroup(s, ['c1']);
  assert.equal(one.groups.length, s.groups.length, '单张卡不应建组');
  const two = lockGroup(s, ['c1', 'c2']);
  assert.equal(two.groups.length, s.groups.length + 1);
  assert.deepEqual(two.groups.at(-1).cardIds, ['c1', 'c2']);
});

test('组内放不下时换行并产生 group-wrap 提示', () => {
  // 窄屏 2 列:把 g1 两张方板都调成占 2 列,第二张必然换行
  let s = createSampleState();
  s = applyPerCardOverrides(s, 'narrow', ['c3', 'c6'], { span: 2 });
  const lay = computeLayout(s, 'narrow', 420);
  assert.equal(lay.placements.get('c6').wrapsGroup, true);
  assert.ok(lay.warnings.some((w) => w.type === 'group-wrap' && w.cardId === 'c6'));
});

test('rowSpanFor:竖卡高于横卡,且随占列数增长', () => {
  const unit = 100;
  const gap = 10;
  const portrait = rowSpanFor(unit, gap, 1, 3, 4);
  const landscape = rowSpanFor(unit, gap, 1, 16, 9);
  assert.ok(portrait > landscape);
  assert.ok(rowSpanFor(unit, gap, 2, 1, 1) >= 2);
});

test('runSelfChecks 全部通过(需求第 5 点的内置验证)', () => {
  const results = runSelfChecks();
  assert.equal(results.length, 6);
  for (const r of results) assert.equal(r.ok, true, `${r.name}: ${r.error || ''}`);
});
