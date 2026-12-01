#!/usr/bin/env node
/*
 * smoke.cjs — 纯逻辑冒烟测试（node test/smoke.cjs）
 * 覆盖：容量/缺失/重复/待确认、复制预览与手工句保留、例外取消重评、
 *       主标改版联动、冻结差异、送印核对。
 */
const assert = require('assert');
const path = require('path');
const D = require(path.join(__dirname, '..', 'js', 'data.js'));
const C = require(path.join(__dirname, '..', 'js', 'core.js'));

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log('  ok -', name);
}

/* ---- 初始样例 ---- */
const state = D.buildInitialState();
let ev = C.evaluate(state);

test('初始：常规标签六条警示均成对重复，花生已标有意重复', () => {
  assert.strictEqual(ev.standard.dupGroups.length, 6);
  assert.deepStrictEqual(
    ev.standard.dupGroups.map((g) => g.allergenId),
    ['peanut', 'milk', 'egg', 'wheat', 'soy', 'treenut']
  );
  assert.strictEqual(ev.standard.dupGroups.find((g) => g.allergenId === 'peanut').intentional, true);
  assert.strictEqual(ev.standard.dupGroups.find((g) => g.allergenId === 'milk').intentional, false);
});

test('初始：小号与迷你标签都缺大豆；迷你标按当前版面装不齐必备警示', () => {
  assert.deepStrictEqual(ev.compact.missing.map((m) => m.allergenId), ['soy']);
  assert.deepStrictEqual(ev.mini.missing.map((m) => m.allergenId), ['soy']);
  assert.ok(ev.mini.cannotFitRequired, '迷你标初始应装不齐必备警示');
  assert.ok(ev.mini.fitAllCost > ev.mini.capacity);
  assert.ok(!ev.compact.cannotFitRequired, '小号标装齐后仍应放得下');
});

test('初始：主标第2版后，旧抄录句进入待确认；手工句不判待确认', () => {
  assert.deepStrictEqual(
    ev.compact.pending.map((p) => p.allergenId + ':' + p.lang).sort(),
    ['egg:en', 'treenut:en', 'treenut:zh']
  );
  assert.deepStrictEqual(
    ev.mini.pending.map((p) => p.allergenId + ':' + p.lang),
    ['milk:en']
  );
});

/* ---- 文字成本：全角按 2、半角按 1 ---- */
test('textCost：中文按 2、半角按 1、全角标点按 2', () => {
  assert.strictEqual(C.textCost('花生'), 4);
  assert.strictEqual(C.textCost('ab'), 2);
  assert.strictEqual(C.textCost('，'), 2);
});

/* ---- 复制预览：手工句默认保留 ---- */
test('复制预览：手工短句默认 keep，非手工的旧句默认 replace，缺语言为 new', () => {
  const preview = C.buildCopyPreview(state, 'mini', 'peanut');
  assert.ok(preview.ok);
  const zh = preview.rows.find((r) => r.lang === 'zh');
  const en = preview.rows.find((r) => r.lang === 'en');
  assert.strictEqual(zh.currentSourceType, 'manual');
  assert.strictEqual(zh.action, 'keep');
  assert.strictEqual(en.currentSourceType, 'manual');
  assert.strictEqual(en.action, 'keep');
  const soy = C.buildCopyPreview(state, 'mini', 'soy');
  assert.ok(soy.rows.every((r) => r.changeKind === 'new' && r.action === 'replace'));
});

test('复制落盘：保留的手工句不被覆盖，新语言按主标文字写入', () => {
  const s = D.buildInitialState();
  const p = C.buildCopyPreview(s, 'mini', 'peanut');
  C.applyCopy(s, p);
  const entry = s.sizes.mini.entries.find((e) => e.allergenId === 'peanut');
  assert.strictEqual(entry.shorts.zh.text, D.MANUAL_SHORTS.peanut.zh, '手工中文句保留');
  assert.strictEqual(entry.shorts.en.text, D.MANUAL_SHORTS.peanut.en, '手工英文句保留');

  const p2 = C.buildCopyPreview(s, 'mini', 'soy');
  C.applyCopy(s, p2);
  const soy = s.sizes.mini.entries.find((e) => e.allergenId === 'soy');
  const main = C.entryLangText(s.sizes.standard.entries.find(
    (e) => e.allergenId === 'soy' && e.location === 'body'
  ), 'zh');
  assert.strictEqual(soy.shorts.zh.text, main);
  assert.strictEqual(C.shortStatus(s, soy, 'zh'), 'confirmed');
});

test('用户显式要求覆盖时，手工句会被主标文字替换', () => {
  const s = D.buildInitialState();
  const p = C.buildCopyPreview(s, 'mini', 'peanut');
  p.rows.forEach((r) => (r.action = 'replace'));
  C.applyCopy(s, p);
  const entry = s.sizes.mini.entries.find((e) => e.allergenId === 'peanut');
  const main = D.BODY_VARIANTS.peanut.v2.zh;
  assert.strictEqual(entry.shorts.zh.text, main);
  assert.strictEqual(entry.shorts.zh.sourceType, 'copy');
});

/* ---- 迷你标演示路径：修订 + 补齐大豆后不超限、无缺失、无待确认 ---- */
test('迷你标修订路径：换手工句 + 补齐大豆（仅中文）后容量达标且状态干净', () => {
  const s = D.buildInitialState();
  C.setManualShort(s, 'mini', 'milk', 'en');
  const preview = C.buildCopyPreview(s, 'mini', 'soy');
  // 迷你标英文非规范要求，版面不够时本次不复制英文
  preview.rows.find((r) => r.lang === 'en').action = 'skip';
  C.applyCopy(s, preview);
  const r = C.evaluate(s).mini;
  assert.strictEqual(r.missing.length, 0);
  assert.strictEqual(r.pending.length, 0);
  assert.strictEqual(r.cannotFitRequired, false);
  assert.ok(r.overflow <= 0, '修订后不应超限，实际 overflow=' + r.overflow);
  const soy = s.sizes.mini.entries.find((e) => e.allergenId === 'soy');
  assert.ok(soy.shorts.zh && !soy.shorts.en, '大豆只落中文句');
});

/* ---- 待确认：确认后随主标当前文字更新 ---- */
test('确认抄录句：文字更新为主标当前版，状态转 confirmed', () => {
  const s = D.buildInitialState();
  C.confirmShort(s, 'mini', 'milk', 'en');
  const entry = s.sizes.mini.entries.find((e) => e.allergenId === 'milk');
  assert.strictEqual(entry.shorts.en.text, D.BODY_VARIANTS.milk.v2.en);
  assert.strictEqual(C.shortStatus(s, entry, 'en'), 'confirmed');
});

/* ---- 主标再次改版：已确认的抄录句重新待确认 ---- */
test('主标改版后，已确认抄录句重新进入待确认', () => {
  const s = D.buildInitialState();
  C.confirmShort(s, 'mini', 'milk', 'en');
  assert.strictEqual(C.evaluate(s).mini.pending.length, 0);
  C.switchMainVariant(s, 'milk', 'v1'); // 演示改回另一版
  const r = C.evaluate(s).mini;
  assert.strictEqual(r.pending.some((p) => p.allergenId === 'milk' && p.lang === 'en'), true);
});

/* ---- 有意重复例外 ---- */
test('取消有意重复后按实际文本重新提示为重复；重新标记后提示消失', () => {
  const s = D.buildInitialState();
  C.setException(s, 'standard', 'peanut', false);
  const g = C.evaluate(s).standard.dupGroups.find((x) => x.allergenId === 'peanut');
  assert.strictEqual(g.intentional, false);
  C.setException(s, 'standard', 'peanut', true);
  assert.strictEqual(
    C.evaluate(s).standard.dupGroups.find((x) => x.allergenId === 'peanut').intentional,
    true
  );
});

test('例外只在正文+图标实际仍成对时生效；移除图标后重复组消失', () => {
  const s = D.buildInitialState();
  const icon = s.sizes.standard.entries.find(
    (e) => e.allergenId === 'milk' && e.location === 'icon'
  );
  C.removeEntry(s, 'standard', icon.entryId);
  const groups = C.evaluate(s).standard.dupGroups.map((g) => g.allergenId);
  assert.ok(!groups.includes('milk'));
});

/* ---- 字符级 diff ---- */
test('diffTexts：识别删除与新增片段', () => {
  const seg = C.diffTexts('含花生，过敏者勿食', '含花生成分，过敏者请勿食用');
  assert.ok(seg.some((x) => x.type === 'add' && x.text.includes('成分')));
  assert.ok(seg.some((x) => x.type === 'same' && x.text.includes('含花生')));
});

/* ---- 冻结与差异 ---- */
test('冻结后改主标：diffAgainstFrozen 能定位变化条目与文字片段', () => {
  const s = D.buildInitialState();
  C.freezeForPrint(s, 'standard', '首版送印');
  assert.ok(s.sizes.standard.frozen);
  const frozenBefore = JSON.stringify(s.sizes.standard.frozen.entries);
  C.switchMainVariant(s, 'peanut', 'v1');
  const diff = C.diffAgainstFrozen(s, 'standard');
  const changed = diff.changed.filter((c) => c.allergenId === 'peanut');
  assert.strictEqual(changed.length, 2, '中英各一条');
  assert.ok(changed.every((c) => c.segments.some((x) => x.type !== 'same')));
  // 冻结快照本身不被后续编辑改动
  assert.strictEqual(JSON.stringify(s.sizes.standard.frozen.entries), frozenBefore);
  C.unfreeze(s, 'standard');
  assert.strictEqual(s.sizes.standard.frozen, null);
});

/* ---- 送印核对 ---- */
test('送印核对：状态干净的任务全项通过，尺寸与文字一一对应', () => {
  const s = D.buildInitialState();
  C.setManualShort(s, 'mini', 'milk', 'en');
  const preview = C.buildCopyPreview(s, 'mini', 'soy');
  preview.rows.find((r) => r.lang === 'en').action = 'skip';
  C.applyCopy(s, preview);
  const fr = C.freezeForPrint(s, 'mini', '修订后送印');
  const result = C.verifyPrint(s, fr.jobId);
  assert.ok(result.ok);
  assert.strictEqual(result.pass, true, JSON.stringify(result.checks, null, 2));
  const sizeCheck = result.checks.find((c) => c.id === 'size');
  assert.ok(sizeCheck.detail.includes('250'), '核对结果应带出版面宽度');
  const poolCheck = result.checks.find((c) => c.id === 'pool');
  assert.ok(poolCheck.detail.includes('全部可在预置文本池找到'));
});

test('送印核对：缺提示与超限的初版任务应失败并指出具体问题', () => {
  const s = D.buildInitialState();
  const fr = C.freezeForPrint(s, 'mini', '问题样例送印');
  const result = C.verifyPrint(s, fr.jobId);
  assert.strictEqual(result.pass, false);
  assert.strictEqual(result.checks.find((c) => c.id === 'missing').pass, false);
  assert.strictEqual(result.checks.find((c) => c.id === 'capacity').pass, false);
  // 修订并重新送印后通过
  C.setManualShort(s, 'mini', 'milk', 'en');
  const preview = C.buildCopyPreview(s, 'mini', 'soy');
  preview.rows.find((r) => r.lang === 'en').action = 'skip';
  C.applyCopy(s, preview);
  const fr2 = C.freezeForPrint(s, 'mini', '重新送印');
  const result2 = C.verifyPrint(s, fr2.jobId);
  assert.strictEqual(result2.pass, true);
  assert.strictEqual(s.printJobs.length, 2, '保留两次送印记录');
});

test('清单文字均能回溯到预置池；篡改后核对失败', () => {
  const s = D.buildInitialState();
  const fr = C.freezeForPrint(s, 'compact', '');
  const job = s.printJobs.find((j) => j.jobId === fr.jobId);
  job.manifest.items[0].text = '自由发挥的一句话';
  const result = C.verifyPrint(s, fr.jobId);
  assert.strictEqual(result.checks.find((c) => c.id === 'pool').pass, false);
});

test('历史任务按自持快照核对：送印后再改版，旧任务报偏离而新任务通过', () => {
  const s = D.buildInitialState();
  C.setManualShort(s, 'mini', 'milk', 'en');
  const preview = C.buildCopyPreview(s, 'mini', 'soy');
  preview.rows.find((r) => r.lang === 'en').action = 'skip';
  C.applyCopy(s, preview);
  const first = C.freezeForPrint(s, 'mini', '首版').jobId;

  // 送印后主标改版并同步到小号标，版面已偏离首版快照
  C.switchMainVariant(s, 'soy', 'v1');
  C.confirmShort(s, 'mini', 'soy', 'zh');
  const v1 = C.verifyPrint(s, first);
  const snap1 = v1.checks.find((c) => c.id === 'snapshot');
  assert.strictEqual(snap1.pass, false);
  assert.ok(snap1.detail.includes('大豆'), '应指出大豆文字已改：' + snap1.detail);
  assert.strictEqual(v1.pass, false);

  // 重新送印；首版任务的核对结论不被覆盖
  const second = C.freezeForPrint(s, 'mini', '重新送印').jobId;
  const v1Again = C.verifyPrint(s, first);
  assert.strictEqual(v1Again.checks.find((c) => c.id === 'snapshot').pass, false);
  const v2 = C.verifyPrint(s, second);
  assert.strictEqual(v2.pass, true);
  assert.strictEqual(s.printJobs.length, 2);
});

test('旧版持久化任务（无自持快照）回退到当前冻结版，核对不崩溃', () => {
  const s = D.buildInitialState();
  const fr = C.freezeForPrint(s, 'mini', '');
  const job = s.printJobs.find((j) => j.jobId === fr.jobId);
  delete job.snapshot; // 模拟旧版本写入的任务
  const result = C.verifyPrint(s, fr.jobId);
  assert.ok(result.ok);
  assert.strictEqual(result.checks.find((c) => c.id === 'snapshot').pass, true);
});

console.log('\n' + passed + ' tests passed');
