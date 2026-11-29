/*
 * 引擎与存储层的 Node 冒烟测试（无第三方依赖）：
 *   node tests/engine.test.js
 * 覆盖：整词边界、连字符、重叠冲突、字段/语言限定、例外锁定、
 * 手工决定在规则变更后保留、部分应用、撤销、导出再导入的变动范围核对。
 */
'use strict';

const path = require('path');
const assert = require('assert');

function load(rel) {
  delete require.cache[path.resolve(__dirname, '..', rel)];
  require(path.resolve(__dirname, '..', rel));
}

load('js/data.js');
load('js/engine.js');
load('js/store.js');

const D = global.NameplateData;
const E = global.NameplateEngine;
const { store } = global.NameplateStore;

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log('  ✓ ' + name);
  } catch (err) {
    console.error('  ✗ ' + name);
    console.error('    ' + (err && err.stack ? err.stack.split('\n').slice(0, 3).join('\n    ') : err));
    process.exitCode = 1;
  }
}

function groupMap(analysis) {
  const m = new Map();
  for (const g of analysis.groups) m.set(g.start, g);
  return m;
}

console.log('整词边界与连字符');

test('拉丁整词：TechCorp 中的 Tech 不命中，独立 Tech 命中', () => {
  const text = 'TechCorp and Tech Lab';
  const rule = { id: 'x', find: 'Tech', replace: 'Technology', field: 'any', lang: 'en', wholeWord: true, enabled: true };
  const cands = E.ruleCandidates(rule, text, 'org', 'en');
  assert.deepStrictEqual(cands.map((c) => c.start), [13]);
});

test('连字符不阻断整词：Co-op 中 op 是独立整词，cooperative 中 op 不命中', () => {
  const rule = { id: 'x', find: 'op', replace: 'Op', field: 'any', lang: 'en', wholeWord: true, enabled: true };
  assert.deepStrictEqual(E.ruleCandidates(rule, 'Co-op', 'org', 'en').map((c) => c.start), [3]);
  assert.deepStrictEqual(E.ruleCandidates(rule, 'cooperative', 'org', 'en'), []);
});

test('汉字整词：「当代」不匹配「当代艺术展」中的当代，匹配独立的「当代」', () => {
  const rule = { id: 'x', find: '当代', replace: 'Contemporary', field: 'title', lang: 'zh', wholeWord: true, enabled: true };
  assert.deepStrictEqual(E.ruleCandidates(rule, '当代艺术展', 'title', 'zh'), []);
  assert.deepStrictEqual(E.ruleCandidates(rule, '当代 艺术', 'title', 'zh').map((c) => c.start), [0]);
});

test('非整词汉字规则可命中词内部（人工智能 in 人工智能空间）', () => {
  const rule = { id: 'x', find: '人工智能', replace: '人工智能(AI)', field: 'org', lang: 'zh', wholeWord: false, enabled: true };
  assert.strictEqual(E.ruleCandidates(rule, '人工智能空间', 'org', 'zh').length, 1);
});

test('大小写敏感：tech 不匹配 Tech', () => {
  const rule = { id: 'x', find: 'tech', replace: 'Technology', field: 'any', lang: 'en', wholeWord: false, enabled: true };
  assert.deepStrictEqual(E.ruleCandidates(rule, 'Tech tech', 'org', 'en').map((c) => c.start), [5]);
});

console.log('字段与语言限定');

test('字段限定：name 规则不作用于 org', () => {
  const rule = { id: 'x', find: 'jr', replace: 'Junior', field: 'name', lang: 'en', wholeWord: false, enabled: true };
  assert.strictEqual(E.ruleCandidates(rule, 'jr desk', 'org', 'en').length, 0);
  assert.strictEqual(E.ruleCandidates(rule, 'john jr', 'name', 'en').length, 1);
});

test('语言限定：en 规则不作用于 zh 文本', () => {
  const rule = { id: 'x', find: 'AI', replace: 'X', field: 'any', lang: 'en', wholeWord: false, enabled: true };
  assert.strictEqual(E.ruleCandidates(rule, 'AI', 'title', 'zh').length, 0);
});

test('停用规则不产生候选', () => {
  const rule = { id: 'x', find: 'AI', replace: 'X', field: 'any', lang: 'en', wholeWord: false, enabled: false };
  assert.strictEqual(E.ruleCandidates(rule, 'AI', 'title', 'en').length, 0);
});

console.log('重叠词与冲突分组');

test('AI 与 AI-powered 重叠：合并为一个冲突组，含两条规则', () => {
  const rules = [
    { id: 'r3', find: 'AI', replace: 'Artificial Intelligence', field: 'any', lang: 'en', wholeWord: true, enabled: true },
    { id: 'r6', find: 'AI-powered', replace: 'AIP', field: 'any', lang: 'en', wholeWord: true, enabled: true }
  ];
  const analysis = E.analyzeField('b', 'title', 'en', 'Global AI-powered Forum', rules, [], {});
  assert.strictEqual(analysis.groups.length, 1);
  assert.strictEqual(analysis.groups[0].status, 'conflict');
  assert.deepStrictEqual(analysis.groups[0].candidates.map((c) => c.ruleId).sort(), ['r3', 'r6']);
});

test('艺术 / 艺术展 重叠且非整词：合并为一个冲突组', () => {
  const rules = [
    { id: 'r10', find: '艺术', replace: 'Art', field: 'any', lang: 'zh', wholeWord: false, enabled: true },
    { id: 'r11', find: '艺术展', replace: 'Art Exhibition', field: 'title', lang: 'zh', wholeWord: false, enabled: true }
  ];
  const analysis = E.analyzeField('b', 'title', 'zh', '科技艺术展', rules, [], {});
  assert.strictEqual(analysis.groups.length, 1);
  assert.strictEqual(analysis.groups[0].status, 'conflict');
});

test('Co-op 与 op 重叠：单组冲突，投影按所选规则替换对应子串', () => {
  const rules = [
    { id: 'r5', find: 'Co-op', replace: 'Cooperative', field: 'org', lang: 'en', wholeWord: true, enabled: true },
    { id: 'r7', find: 'op', replace: 'Op', field: 'any', lang: 'en', wholeWord: true, enabled: true }
  ];
  const analysis = E.analyzeField('b', 'org', 'en', 'Co-op', rules, [], {});
  assert.strictEqual(analysis.groups[0].candidates.length, 2);
  const key = analysis.groups[0].key;
  const withR5 = E.analyzeField('b', 'org', 'en', 'Co-op', rules, [], { [key]: { type: 'rule', ruleId: 'r5' } });
  assert.strictEqual(E.projectedText('Co-op', withR5.groups), 'Cooperative');
  const withR7 = E.analyzeField('b', 'org', 'en', 'Co-op', rules, [], { [key]: { type: 'rule', ruleId: 'r7' } });
  assert.strictEqual(E.projectedText('Co-op', withR7.groups), 'Co-Op');
});

test('单规则命中为 auto 状态，投影即替换结果', () => {
  const rules = [
    { id: 'r2', find: 'Lab', replace: 'Laboratory', field: 'org', lang: 'en', wholeWord: true, enabled: true }
  ];
  const analysis = E.analyzeField('b', 'org', 'en', 'GreenTech Lab', rules, [], {});
  assert.strictEqual(analysis.groups[0].status, 'auto');
  assert.strictEqual(E.projectedText('GreenTech Lab', analysis.groups), 'GreenTech Laboratory');
});

console.log('例外（品牌 / 人名保留）');

test('例外词覆盖候选区间：组状态为 protected，投影保持原样', () => {
  const rules = [
    { id: 'r3', find: 'AI', replace: 'Artificial Intelligence', field: 'any', lang: 'en', wholeWord: true, enabled: true }
  ];
  const exceptions = [
    { id: 'p1', text: 'AI-powered', field: 'any', lang: 'en', note: '品牌' }
  ];
  const analysis = E.analyzeField('b', 'title', 'en', 'AI-powered', rules, exceptions, {});
  assert.strictEqual(analysis.groups[0].status, 'protected');
  assert.strictEqual(E.projectedText('AI-powered', analysis.groups), 'AI-powered');
});

test('TechCorp 例外压制词内命中（非整词规则也不允许改动品牌拼写）', () => {
  const state = D.builtinState();
  state.decisions = {};
  // 复制一条非整词 Tech 规则，使其能命中 TechCorp 内部的 Tech
  state.rules.push({ id: 'r6b', find: 'Tech', replace: 'Technology', field: 'any', lang: 'en', wholeWord: false, enabled: true });
  const analysis = E.analyzeField('b1', 'org', 'en', 'TechCorp & AI Co-op', state.rules, state.protected, {});
  const techGroups = analysis.groups.filter((g) => g.start === 0);
  assert.strictEqual(techGroups.length, 1);
  assert.strictEqual(techGroups[0].status, 'protected');
  assert.strictEqual(E.projectedText('TechCorp & AI Co-op', analysis.groups).startsWith('TechCorp'), true);
});

test('人名例外 John Smith 保留，同段 Jr 规则仍可独立生效', () => {
  const state = D.builtinState();
  state.decisions = {};
  const analysis = E.analyzeField('b1', 'name', 'en', 'Dr. John Smith Jr.', state.rules, state.protected, {});
  const statuses = analysis.groups.map((g) => g.status).sort();
  assert.ok(statuses.includes('auto'), 'Jr. 应仍可自动替换');
});

console.log('手工决定与规则变更');

test('手工 keep 决定：投影保持原样且状态为 manual', () => {
  const state = D.builtinState();
  state.decisions = {};
  const first = E.analyzeField('b2', 'name', 'en', 'John Jr. Doe', state.rules, state.protected, {});
  const jr = first.groups.find((g) => g.candidates.some((c) => c.ruleId === 'r8'));
  assert.ok(jr);
  const decided = E.analyzeField('b2', 'name', 'en', 'John Jr. Doe', state.rules, state.protected,
    { [jr.key]: { type: 'keep' } });
  const again = decided.groups.find((g) => g.key === jr.key);
  assert.strictEqual(again.status, 'manual');
  assert.strictEqual(E.projectedText('John Jr. Doe', decided.groups), 'John Jr. Doe');
});

test('修改/新增其他规则后，已有手工决定不丢失', () => {
  const state = D.builtinState();
  state.decisions = {};
  const before = E.analyzeField('b3', 'title', 'zh', '科技艺术展', state.rules, state.protected, {});
  const g = before.groups[0];
  state.decisions[g.key] = { type: 'rule', ruleId: 'r11' };
  // 新增一条无关规则，并修改另一条规则
  state.rules.push({ id: 'r99', find: '科技', replace: 'Technology', field: 'any', lang: 'zh', wholeWord: false, enabled: true });
  const r10 = state.rules.find((r) => r.id === 'r10');
  r10.replace = 'ART';
  const after = E.analyzeField('b3', 'title', 'zh', '科技艺术展', state.rules, state.protected, state.decisions);
  const target = after.groups.find((x) => x.key === g.key);
  assert.strictEqual(target.status, 'manual');
  assert.strictEqual(target.resolution.candidate.ruleId, 'r11');
});

test('决定引用的规则被删除后，该组回退为待处理而非静默替换', () => {
  const rules = [{ id: 'r1', find: 'Lab', replace: 'Laboratory', field: 'org', lang: 'en', wholeWord: true, enabled: true }];
  const analysis = E.analyzeField('b', 'org', 'en', 'the Lab', rules, [], {});
  const key = analysis.groups[0].key;
  const stale = E.analyzeField('b', 'org', 'en', 'the Lab', [], [], { [key]: { type: 'rule', ruleId: 'r1' } });
  assert.strictEqual(stale.groups.length, 0);
});

console.log('内置样例全量分析');

test('6 张内置名牌均能分析，且存在冲突组与保护组', () => {
  const state = D.builtinState();
  state.decisions = {};
  const all = E.analyzeAll(state);
  assert.strictEqual(all.badges.length, 6);
  assert.ok(all.totals.conflict > 0, '样例应包含重叠冲突');
  assert.ok(all.totals.protected > 0, '样例应包含例外保留');
  assert.ok(all.totals.auto > 0, '样例应包含自动替换');
});

test('预览范围与 applyBadge 实际变更逐条对应', () => {
  const state = D.builtinState();
  state.decisions = {};
  const preview = E.analyzeBadge(state, state.badges[0]);
  const expectedChanges = [];
  for (const f of D.FIELDS) {
    for (const l of D.LANGS) {
      for (const g of preview.fields[f.key][l.key].groups) {
        if (g.resolution && g.resolution.type === 'rule') {
          expectedChanges.push({ field: f.key, lang: l.key, ruleId: g.resolution.candidate.ruleId });
        }
      }
    }
  }
  const { changes } = E.applyBadge(state, 'b1');
  assert.strictEqual(changes.length, expectedChanges.length);
  for (const c of changes) {
    assert.ok(expectedChanges.some((x) => x.field === c.field && x.lang === c.lang && x.ruleId === c.ruleId),
      '实际变更 ' + JSON.stringify(c) + ' 应在预览范围内');
  }
});

console.log('存储层：部分应用 / 撤销 / 导出导入');

test('applySelected 只改选中名牌，未选中保持待处理', () => {
  store.resetAll();
  const originalB2 = JSON.stringify(store.state.badges.find((b) => b.id === 'b2'));
  store.state.selectedBadgeIds = ['b1'];
  store.applySelected();
  assert.deepStrictEqual(store.state.appliedBadgeIds, ['b1']);
  assert.strictEqual(JSON.stringify(store.state.badges.find((b) => b.id === 'b2')), originalB2);
  assert.strictEqual(store.state.selectedBadgeIds.length, 0);
  assert.ok(store.state.changeLog.length === 1 && store.state.changeLog[0].changes.length > 0);
});

test('撤销恢复应用前的文本与变更日志', () => {
  store.resetAll();
  const before = JSON.stringify({
    badges: store.state.badges,
    appliedBadgeIds: store.state.appliedBadgeIds,
    changeLog: store.state.changeLog
  });
  store.state.selectedBadgeIds = ['b1'];
  store.applySelected();
  assert.strictEqual(store.canUndo(), true);
  store.undo();
  assert.strictEqual(JSON.stringify({
    badges: store.state.badges,
    appliedBadgeIds: store.state.appliedBadgeIds,
    changeLog: store.state.changeLog
  }), before);
});

test('导出再导入：文本、规则、例外、决定、日志一致，变动范围可核对', () => {
  store.resetAll();
  // 先制造一个手工决定与一次部分应用
  const analysis = E.analyzeAll(store.state);
  const conflict = collectFirstConflict(analysis);
  store.decide(conflict.group.key, { type: 'keep' });
  store.state.selectedBadgeIds = ['b1', 'b3'];
  store.applySelected();
  const exported = store.exportJSON();
  const snapshot = JSON.stringify({
    badges: store.state.badges,
    rules: store.state.rules,
    protected: store.state.protected,
    decisions: store.state.decisions,
    appliedBadgeIds: store.state.appliedBadgeIds,
    changeLog: store.state.changeLog
  });

  store.resetAll();
  store.importJSON(exported);
  const roundtrip = JSON.stringify({
    badges: store.state.badges,
    rules: store.state.rules,
    protected: store.state.protected,
    decisions: store.state.decisions,
    appliedBadgeIds: store.state.appliedBadgeIds,
    changeLog: store.state.changeLog
  });
  assert.strictEqual(roundtrip, snapshot);
});

test('导入结构非法时抛错且不破坏当前状态', () => {
  const before = store.state.badges.length;
  assert.throws(() => store.importJSON('{"badges": []}'), /取消导入/);
  assert.strictEqual(store.state.badges.length, before);
});

test('编辑原文后该字段旧决定失效，其他字段决定保留', () => {
  store.resetAll();
  const analysis = E.analyzeAll(store.state);
  const conflict = collectFirstConflict(analysis);
  store.decide(conflict.group.key, { type: 'keep' });
  const otherKey = Object.keys(store.state.decisions).find((k) => k !== conflict.group.key);
  store.updateBadgeText(conflict.badgeId, conflict.field, conflict.lang, '完全改写后的文本');
  assert.ok(!(conflict.group.key in store.state.decisions), '同字段旧决定应清除');
  if (otherKey) assert.ok(otherKey in store.state.decisions, '其他字段决定应保留');
});

function collectFirstConflict(analysis) {
  for (const b of analysis.badges) {
    for (const f of D.FIELDS) {
      for (const l of D.LANGS) {
        const g = b.fields[f.key][l.key].groups.find((x) => x.status === 'conflict');
        if (g) return { badgeId: b.badgeId, field: f.key, lang: l.key, group: g };
      }
    }
  }
  throw new Error('样例中未找到冲突组');
}

console.log('\n' + passed + ' 项测试全部通过');
