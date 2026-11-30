/* 核心逻辑测试：node test.js */
const assert = require('assert');
const Logic = require('./logic.js');
const SAMPLES = require('./samples.js');

let n = 0;
function t(name, fn) { fn(); n++; console.log('ok -', name); }

t('内置三份样例均通过校验', () => {
  for (const k of ['paper', 'fabric', 'film']) {
    const errs = Logic.validateForm(Logic.clone(SAMPLES[k]));
    assert.deepStrictEqual(errs, [], k + ': ' + errs.join('; '));
  }
});

t('条件循环引用给出具体位置（完整环路）', () => {
  const f = Logic.clone(SAMPLES.film);
  f.conditions.find((c) => c.id === 'm_corona').clauses.push({ kind: 'condition', ref: 'm_highadh' });
  const errs = Logic.validateForm(f);
  const cyc = errs.find((e) => e.includes('循环'));
  assert(cyc, '应报告循环: ' + errs.join('; '));
  assert(cyc.includes('电晕处理') && cyc.includes('高附着要求'), cyc);
});

t('引用不存在字段给出条件名与子句序号', () => {
  const f = Logic.clone(SAMPLES.film);
  f.conditions[1].clauses[1].field = 'corona2';
  const errs = Logic.validateForm(f);
  const e = errs.find((x) => x.includes('corona2'));
  assert(e && e.includes('高附着要求') && e.includes('第 2 条'), e);
});

t('字段引用不存在条件给出字段名', () => {
  const f = Logic.clone(SAMPLES.film);
  f.fields.find((x) => x.key === 'corona').visibleWhen = 'nope';
  const errs = Logic.validateForm(f);
  const e = errs.find((x) => x.includes('nope'));
  assert(e && e.includes('电晕值'), e);
});

t('两层联动求值（条件引用另一条件的结果）', () => {
  const f = Logic.clone(SAMPLES.film);
  let conds = Logic.evalConditions(f, { surface: '电晕', corona: 40 });
  assert(conds.m_corona && conds.m_highadh);
  conds = Logic.evalConditions(f, { surface: '电晕', corona: 30 });
  assert(conds.m_corona && !conds.m_highadh);
  conds = Logic.evalConditions(f, { surface: '涂布', corona: 40 });
  assert(!conds.m_corona && !conds.m_highadh);
});

t('任一满足(OR) + 引用另一条件', () => {
  const f = Logic.clone(SAMPLES.fabric);
  let conds = Logic.evalConditions(f, { washTest: true });
  assert(conds.f_wash && conds.f_washany);
  conds = Logic.evalConditions(f, { colorfast: '2' });
  assert(!conds.f_wash && conds.f_washany);
  conds = Logic.evalConditions(f, { colorfast: '5' });
  assert(!conds.f_wash && !conds.f_washany);
});

t('隐藏暂存、级联隐藏、恢复回填、导出仅含有效字段', () => {
  const f = Logic.clone(SAMPLES.film);
  const d = { values: { material: 'PET', transparency: 92, surface: '电晕', corona: 40, adhesion: '优' }, stash: {}, invalid: [] };
  Logic.reconcile(f, d);
  assert.strictEqual(d.values.adhesion, '优');

  d.values.surface = '无'; // 第一层断开 → corona 隐藏 → 第二层级联 → adhesion 也隐藏
  Logic.reconcile(f, d);
  assert(!('corona' in d.values) && d.stash.corona === 40, 'corona 应被暂存');
  assert(!('adhesion' in d.values) && d.stash.adhesion === '优', 'adhesion 应被级联暂存');

  let exp = Logic.exportAnswers(f, d);
  assert(!('corona' in exp.answers) && !('adhesion' in exp.answers), '导出不含隐藏字段');
  assert.strictEqual(exp.answers.material, 'PET');

  d.values.surface = '电晕'; // 条件恢复 → 暂存值回填（含级联）
  Logic.reconcile(f, d);
  assert.strictEqual(d.values.corona, 40);
  assert.strictEqual(d.values.adhesion, '优');
  assert.deepStrictEqual(d.stash, {});
  exp = Logic.exportAnswers(f, d);
  assert.strictEqual(exp.answers.adhesion, '优');
});

t('类型修改：可沿用的值保留，不可沿用的标记在原字段', () => {
  const oldF = Logic.clone(SAMPLES.film);
  const newF = Logic.clone(SAMPLES.film);
  const d = { values: { transparency: 92.5, remark: 'hello', material: 'PET' }, stash: {}, invalid: [] };

  const tr = newF.fields.find((x) => x.key === 'transparency');
  tr.type = 'select'; tr.options = ['≥90%', '80–90%', '<80%']; // 92.5 不可沿用
  newF.fields.find((x) => x.key === 'remark').type = 'number'; // 'hello' 不可沿用

  const invalid = Logic.migrateDraft(oldF, newF, d);
  assert.strictEqual(invalid.length, 2);
  assert(d.invalid.find((i) => i.key === 'transparency' && i.value === 92.5));
  assert(d.invalid.find((i) => i.key === 'remark' && i.value === 'hello'));
  assert(!('transparency' in d.values) && !('remark' in d.values));
  assert.strictEqual(d.values.material, 'PET', '未受影响的字段保持不动');

  // 可沿用：number → text
  const newF2 = Logic.clone(SAMPLES.film);
  newF2.fields.find((x) => x.key === 'thickness').type = 'text';
  const d2 = { values: { thickness: 0.05 }, stash: {}, invalid: [] };
  const inv2 = Logic.migrateDraft(oldF, newF2, d2);
  assert.strictEqual(inv2.length, 0);
  assert.strictEqual(d2.values.thickness, '0.05');

  // 可沿用：select 选项收缩但旧值仍在新选项中
  const newF3 = Logic.clone(SAMPLES.film);
  newF3.fields.find((x) => x.key === 'material').options = ['PET', 'PE'];
  const d3 = { values: { material: 'PET' }, stash: {}, invalid: [] };
  assert.strictEqual(Logic.migrateDraft(oldF, newF3, d3).length, 0);
  assert.strictEqual(d3.values.material, 'PET');
});

t('字段删除后旧值进入遗留标记', () => {
  const oldF = Logic.clone(SAMPLES.film);
  const newF = Logic.clone(SAMPLES.film);
  newF.fields = newF.fields.filter((x) => x.key !== 'remark');
  const d = { values: { remark: '要删的字段值' }, stash: {}, invalid: [] };
  const invalid = Logic.migrateDraft(oldF, newF, d);
  assert.strictEqual(invalid.length, 1);
  assert.strictEqual(invalid[0].key, 'remark');
  assert(!('remark' in d.values));
});

t('导出报告必填未填（含条件必填）', () => {
  const f = Logic.clone(SAMPLES.film);
  const d = { values: { surface: '电晕' }, stash: {}, invalid: [] };
  Logic.reconcile(f, d);
  const exp = Logic.exportAnswers(f, d);
  assert(exp.missingRequired.includes('透明度'));
  assert(exp.missingRequired.includes('膜材质'));
  assert(exp.missingRequired.includes('电晕值'), '条件必填在条件成立时生效');
  assert(!exp.missingRequired.includes('附着力等级'), '第二层条件未成立，不要求必填');
});

t('演示场景端到端：两层联动 + 无效旧值 + 导出与预览一致', () => {
  // 复刻 app.js runDemo 的逻辑路径
  const saved = Logic.clone(SAMPLES.film);
  const editing = Logic.clone(SAMPLES.film);
  const d = { values: { material: 'PET', transparency: 92.5, surface: '电晕' }, stash: {}, invalid: [] };
  Logic.reconcile(editing, d);
  assert.strictEqual(Logic.fieldStates(editing, d.values).states.corona.visible, true);

  d.values.corona = 40;
  Logic.reconcile(editing, d);
  assert.strictEqual(Logic.fieldStates(editing, d.values).states.adhesion.visible, true);
  d.values.adhesion = '优';

  const tr = editing.fields.find((x) => x.key === 'transparency');
  tr.type = 'select'; tr.options = ['≥90%', '80–90%', '<80%'];
  assert.deepStrictEqual(Logic.validateForm(editing), []);
  const invalid = Logic.migrateDraft(saved, editing, d);
  assert.strictEqual(invalid.length, 1);
  assert.strictEqual(invalid[0].key, 'transparency');

  // 确认作废后继续试填，导出只含当前有效字段
  d.invalid.length = 0;
  d.values.transparency = '≥90%';
  Logic.reconcile(editing, d);
  const exp = Logic.exportAnswers(editing, d);
  assert.deepStrictEqual(exp.answers, {
    material: 'PET', transparency: '≥90%', surface: '电晕', corona: 40, adhesion: '优',
  });
  assert.deepStrictEqual(exp.missingRequired, []);
});

console.log(`\n${n} 个测试全部通过`);
