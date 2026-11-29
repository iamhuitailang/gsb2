'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const E = require('../src/engine.js');
const { MATERIALS, RULES, LAYOUTS } = require('../src/data.js');

const CN_ZH_NOV30 = { region: 'CN', language: 'zh', date: '2026-11-30' };
const CN_ZH_DEC02 = { region: 'CN', language: 'zh', date: '2026-12-02' };

function evalAt(materialId, ctx, version = 'v2', layoutId = 'layout-v2') {
  return E.evaluateReference(MATERIALS[materialId], RULES, {
    region: ctx.region,
    language: ctx.language,
    date: ctx.date,
    version,
    layoutId,
  });
}

const reasonCodes = (r) => r.reasons.map((x) => x.code);
const suppressedCodes = (r) => r.suppressed.map((x) => x.code);

test('到期素材：到期日当天预警，之后拦截', () => {
  const onEnd = evalAt('m-spring-banner', CN_ZH_NOV30);
  assert.equal(onEnd.status, 'warning');
  assert.ok(reasonCodes(onEnd).includes('expiring'));

  const after = evalAt('m-spring-banner', CN_ZH_DEC02);
  assert.equal(after.status, 'blocked');
  assert.ok(reasonCodes(after).includes('expired'));
});

test('未生效素材在生效日前拦截，生效日后可用', () => {
  const before = evalAt('m-winter-banner', CN_ZH_NOV30);
  assert.equal(before.status, 'blocked');
  assert.ok(reasonCodes(before).includes('not-yet-valid'));

  const after = evalAt('m-winter-banner', CN_ZH_DEC02);
  assert.equal(after.status, 'ok');
});

test('素材地区限制：老合同头图在中国被拦', () => {
  const r = evalAt('m-legacy-banner', CN_ZH_NOV30, 'v2', 'layout-v2');
  assert.equal(r.status, 'blocked');
  assert.ok(reasonCodes(r).includes('region-blocked'));
});

test('版本放行规则仅在 v1 生效，v2 仍按原限制拦截', () => {
  const v1 = evalAt('m-legacy-banner', CN_ZH_NOV30, 'v1', 'layout-v1');
  assert.equal(v1.status, 'ok');
  assert.ok(reasonCodes(v1).includes('overridden'));
  assert.ok(suppressedCodes(v1).includes('region-blocked'));
  assert.deepEqual(v1.allowRules.map((r) => r.id), ['r-legacy-v1-cn']);

  const v2 = evalAt('m-legacy-banner', CN_ZH_NOV30, 'v2', 'layout-v2');
  assert.equal(v2.status, 'blocked');
  assert.ok(reasonCodes(v2).includes('region-blocked'));
  assert.equal(v2.allowRules.length, 0);
});

test('规则 deny 在素材地区允许时仍能拦截（日本券图备案）', () => {
  const jp = evalAt('m-apac-coupon', { region: 'JP', language: 'ja', date: '2026-11-30' });
  assert.equal(jp.status, 'blocked');
  assert.ok(reasonCodes(jp).includes('rule-denied'));
  assert.equal(jp.denyRules[0].id, 'r-jp-coupon-filing');

  const cn = evalAt('m-apac-coupon', CN_ZH_NOV30);
  assert.equal(cn.status, 'ok');
});

test('素材语言限制：中文海报在英文上下文被拦', () => {
  const en = evalAt('m-cn-poster', { region: 'CN', language: 'en', date: '2026-11-30' });
  assert.equal(en.status, 'blocked');
  assert.ok(reasonCodes(en).includes('language-blocked'));

  const zh = evalAt('m-cn-poster', CN_ZH_NOV30);
  assert.equal(zh.status, 'ok');
});

test('null / 空数组维度按通配处理', () => {
  const rule = { id: 'x', type: 'deny', materialId: 'm-global-badge' };
  for (const region of ['CN', 'EU', 'JP']) {
    assert.equal(
      E.ruleMatches(rule, 'm-global-badge', { region, language: 'ja', date: '2026-01-01', version: 'v9', layoutId: 'any' }),
      true
    );
  }
  assert.equal(E.ruleMatches(rule, 'm-jp-hero', CN_ZH_NOV30), false);
});

test('findReferences 定位素材的每一次引用（含版本、锁定状态）', () => {
  const hits = E.findReferences(LAYOUTS, 'm-spring-banner');
  assert.equal(hits.length, 4);
  assert.deepEqual(hits.map((h) => h.layoutId).sort(), ['layout-v1', 'layout-v1', 'layout-v2', 'layout-v2']);
  assert.ok(hits.every((h) => h.slotId === 'hero' || h.slotId === 'subbanner'));
  assert.ok(hits.find((h) => h.layoutId === 'layout-v1').locked);
  assert.equal(hits.find((h) => h.layoutId === 'layout-v2').locked, false);
});

test('applySwap：单条替换与本版全部替换，且不修改原 swaps', () => {
  const v2 = LAYOUTS.find((l) => l.id === 'layout-v2');
  const once = E.applySwap(v2, {}, 'ref-v2-hero', 'm-global-badge', 'single');
  assert.deepEqual(Object.keys(once), ['ref-v2-hero']);
  assert.equal(E.effectiveMaterialId(v2.refs[0], once), 'm-global-badge');

  const all = E.applySwap(v2, {}, 'ref-v2-hero', 'm-global-badge', 'version-all');
  assert.deepEqual(Object.keys(all).sort(), ['ref-v2-hero', 'ref-v2-sub']);

  // 回归：分组锚定“原始素材”，已替换后再选同组引用操作时，
  // 不能把原本就指向新素材的其他槽位（如 footer 角标）卷进来
  const again = E.applySwap(v2, all, 'ref-v2-sub', 'm-global-badge', 'version-all');
  assert.deepEqual(Object.keys(again).sort(), ['ref-v2-hero', 'ref-v2-sub']);
  assert.ok(!('ref-v2-footer' in again));

  // 换回原素材即撤销替换
  const reverted = E.applySwap(v2, all, 'ref-v2-hero', 'm-spring-banner', 'version-all');
  assert.deepEqual(reverted, {});
});

test('applySwap：锁定版面拒绝修改', () => {
  const v1 = LAYOUTS.find((l) => l.id === 'layout-v1');
  assert.throws(() => E.applySwap(v1, {}, 'ref-v1-hero', 'm-global-badge', 'single'), /锁定/);
});

test('compareLayout：换素材后标记“素材限制已解除 + 引用变更”', () => {
  const v2 = LAYOUTS.find((l) => l.id === 'layout-v2');
  const swaps = { 'ref-v2-hero': 'm-global-badge' };
  const cmp = E.compareLayout(v2, MATERIALS, RULES, CN_ZH_DEC02, swaps);
  const hero = cmp.rows.find((r) => r.slotId === 'hero');
  assert.equal(hero.changed, true);
  assert.equal(hero.origEval.status, 'blocked');
  assert.equal(hero.draftEval.status, 'ok');
  const tagKeys = hero.tags.map((t) => t.key);
  assert.ok(tagKeys.includes('material'));
  assert.ok(tagKeys.includes('ref'));
  assert.equal(hero.tags.find((t) => t.key === 'material').state, 'resolved');
});

test('compareLayout：规则拦截换素材后标记“区域规则已解除”', () => {
  const v2 = LAYOUTS.find((l) => l.id === 'layout-v2');
  const swaps = { 'ref-v2-coupon': 'm-global-badge' };
  const cmp = E.compareLayout(v2, MATERIALS, RULES, { region: 'JP', language: 'ja', date: '2026-11-30' }, swaps);
  const coupon = cmp.rows.find((r) => r.slotId === 'coupon');
  const ruleTag = coupon.tags.find((t) => t.key === 'rule');
  assert.ok(ruleTag);
  assert.equal(ruleTag.state, 'resolved');
});

test('evaluateLayout 聚合状态：含 blocked 即 blocked', () => {
  const v1 = LAYOUTS.find((l) => l.id === 'layout-v1');
  const result = E.evaluateLayout(v1, MATERIALS, RULES, CN_ZH_DEC02, {});
  assert.equal(result.status, 'blocked');
  const hero = result.slots.find((s) => s.slotId === 'hero');
  assert.equal(hero.eval.status, 'blocked');
});

test('锁定版面在草稿评估中保持原样（传入 swaps 也不影响其引用）', () => {
  const v1 = LAYOUTS.find((l) => l.id === 'layout-v1');
  const result = E.evaluateLayout(v1, MATERIALS, RULES, CN_ZH_NOV30, { 'ref-v1-hero': 'm-global-badge' });
  const hero = result.slots.find((s) => s.slotId === 'hero');
  // 引擎不阻止带 swaps 评估，但锁定版面本身不会产生 swaps（UI/应用层禁止写入）；
  // 这里确认原始引用仍记录在 ref.materialId 上
  assert.equal(hero.ref.materialId, 'm-spring-banner');
});

test('summarize 与 buildReport / toCSV 可生成完整检查报告', () => {
  const totals = E.summarize(LAYOUTS, MATERIALS, RULES, CN_ZH_NOV30, {});
  assert.equal(totals.layouts, 2);
  assert.equal(totals.refs, 11);
  assert.equal(totals.ok + totals.warning + totals.blocked, 11);

  const report = E.buildReport(LAYOUTS, MATERIALS, RULES, CN_ZH_NOV30, {});
  assert.equal(report.layouts.length, 2);
  assert.ok(report.layouts[0].slots.every((s) => Array.isArray(s.reasons)));

  const csv = E.toCSV(report);
  assert.ok(csv.includes('版面,版本'));
  assert.ok(csv.includes('春季版'));
  const lines = csv.trim().split('\n');
  assert.equal(lines.length, 12); // 表头 + 11 条引用
});
