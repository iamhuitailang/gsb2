'use strict';
const assert = require('node:assert');
const IMP = require('./imposition.js');

let passed = 0;
function t(name, fn) {
  try { fn(); passed++; console.log('ok -', name); }
  catch (e) { console.error('FAIL -', name, '\n  ', e.message); process.exitCode = 1; }
}
const labels = (st) => IMP.computeReading(st).map((r) => {
  const pid = IMP.getSlot(st, r.slot);
  return pid ? st.pages.find((p) => p.id === pid).label : null;
});
const gridLabels = (st, g) => g.map((row) => row.map((pid) => (pid ? st.pages.find((p) => p.id === pid).label : null)));

// 1. 8页成册:一张纸 2x2,经典四页/面拼版
t('8页成册(1纸2x2)拼版与阅读顺序', () => {
  const s = IMP.createState({ labels: ['1','2','3','4','5','6','7','8'], layoutKey: '2x2', folds: 'vL_hT', binding: 'L' });
  assert.strictEqual(s.sheets.length, 1);
  assert.deepStrictEqual(gridLabels(s, s.sheets[0].front), [['5','8'],['4','1']]);
  assert.deepStrictEqual(gridLabels(s, s.sheets[0].back),  [['7','6'],['2','3']]);
  assert.deepStrictEqual(labels(s), ['1','2','3','4','5','6','7','8']);
});

// 2. 12页:三张纸 1x2 骑马订嵌套
t('12页(3纸1x2)拼版与阅读顺序', () => {
  const s = IMP.createState({ labels: [...Array(12)].map((_, i) => String(i + 1)), layoutKey: '1x2', folds: 'vL', binding: 'L' });
  assert.strictEqual(s.sheets.length, 3);
  assert.deepStrictEqual(gridLabels(s, s.sheets[0].front), [['12','1']]);
  assert.deepStrictEqual(gridLabels(s, s.sheets[0].back),  [['2','11']]);
  assert.deepStrictEqual(gridLabels(s, s.sheets[1].front), [['10','3']]);
  assert.deepStrictEqual(gridLabels(s, s.sheets[1].back),  [['4','9']]);
  assert.deepStrictEqual(gridLabels(s, s.sheets[2].front), [['8','5']]);
  assert.deepStrictEqual(gridLabels(s, s.sheets[2].back),  [['6','7']]);
  assert.deepStrictEqual(labels(s), [...Array(12)].map((_, i) => String(i + 1)));
});

// 3. 右装订:同样的纸,阅读顺序整体镜像
t('装订边改为右侧后阅读顺序镜像', () => {
  const s = IMP.createState({ labels: ['1','2','3','4','5','6','7','8'], layoutKey: '2x2', folds: 'vL_hT', binding: 'L' });
  const r = IMP.opSetBinding(s, 'R');
  assert.deepStrictEqual(labels(r), ['8','7','6','5','4','3','2','1']);
  // 原状态不被修改
  assert.deepStrictEqual(labels(s), ['1','2','3','4','5','6','7','8']);
});

// 4. 折法改变 → 同样的版面内容,阅读顺序随之改变
t('改变折叠方向改变阅读顺序', () => {
  const s = IMP.createState({ labels: ['1','2','3','4','5','6','7','8'], layoutKey: '2x2', folds: 'vL_hT', binding: 'L' });
  const r = IMP.opSetFolds(s, 'hT_vL');
  assert.notDeepStrictEqual(labels(r), labels(s));
  assert.strictEqual(new Set(labels(r)).size, 8); // 页还是那8页
});

// 5. 插入空白页:容量不够时自动加纸,后续页顺延
t('插入空白页并自动加纸', () => {
  const s = IMP.createState({ labels: ['1','2','3','4','5','6','7','8'], layoutKey: '2x2', folds: 'vL_hT', binding: 'L' });
  const r = IMP.opInsertBlank(s, 3);
  assert.strictEqual(r.sheets.length, 2); // 8槽已满,扩到2纸16槽
  assert.deepStrictEqual(labels(r).slice(0, 5), ['1','2',null,'3','4']);
  assert.strictEqual(labels(r).length, 16);
  // 无效位置:抛错且原状态不变
  assert.throws(() => IMP.opInsertBlank(s, 99), /插入位置无效/);
  assert.strictEqual(s.sheets.length, 1);
});

// 6. 删除空白页
t('删除空白页', () => {
  const s = IMP.createState({ labels: ['1','2',null,'3'], layoutKey: '1x2', folds: 'vL', binding: 'L' });
  assert.deepStrictEqual(labels(s).slice(0, 3), ['1','2',null]);
  const r = IMP.opRemoveBlank(s, 3);
  assert.deepStrictEqual(labels(r).slice(0, 3), ['1','2','3']);
  assert.throws(() => IMP.opRemoveBlank(s, 1), /不是空白页/);
});

// 7. 移动/交换页面,备注随页走
t('移动页面并交换,备注随页走', () => {
  let s = IMP.createState({ labels: ['1','2','3','4'], layoutKey: '1x2', folds: 'vL', binding: 'L', notes: { '3': '此处留白检查' } });
  const p3 = s.pages.find((p) => p.label === '3');
  const p1 = s.pages.find((p) => p.label === '1');
  const slot1 = IMP.findPageSlot(s, p1.id).slot;
  s = IMP.opMovePage(s, p3.id, slot1); // 3 ↔ 1
  assert.deepStrictEqual(labels(s).slice(0, 4), ['3','2','1','4']);
  assert.strictEqual(s.pages.find((p) => p.id === p3.id).note, '此处留白检查');
  const loc = IMP.findPageSlot(s, p3.id);
  assert.strictEqual(loc.pos, 1);
  assert.throws(() => IMP.opMovePage(s, p3.id, IMP.findPageSlot(s, p3.id).slot), /相同/);
});

// 8. 批量移动:先验证结果,再验证无效调整原子性
t('批量移动与无效调整', () => {
  const s = IMP.createState({ labels: ['1','2','3','4','5','6','7','8'], layoutKey: '2x2', folds: 'vL_hT', binding: 'L' });
  const pid = (l) => s.pages.find((p) => p.label === l).id;
  const r = IMP.opBatchMove(s, [pid('2'), pid('3')], 1); // 把2、3提到最前
  assert.deepStrictEqual(labels(r).slice(0, 4), ['2','3','1','4']);
  assert.throws(() => IMP.opBatchMove(s, [], 1), /未选择/);
  assert.throws(() => IMP.opBatchMove(s, [pid('1')], 1), /未发生变化/);
  assert.throws(() => IMP.opBatchMove(s, [pid('1')], 99), /目标位置无效/);
  assert.deepStrictEqual(labels(s), ['1','2','3','4','5','6','7','8']); // 原状态未被污染
});

// 9. 校验:空白位与重复页码给出具体位置
t('空白位与重复页码定位', () => {
  let s = IMP.createState({ labels: ['1','2',null,'3','4','5',null,'6'], layoutKey: '2x2', folds: 'vL_hT', binding: 'L' });
  let v = IMP.validate(s);
  assert.deepStrictEqual(v.blanks.map((b) => b.pos), [3, 7]);
  assert.ok(v.blanks[0].desc.includes('纸1'));
  // 制造重复页码
  const p2 = s.pages.find((p) => p.label === '2');
  s = IMP.opUpdatePage(s, p2.id, { label: '1' });
  v = IMP.validate(s);
  assert.strictEqual(v.duplicates.length, 1);
  assert.strictEqual(v.duplicates[0].label, '1');
  assert.strictEqual(v.duplicates[0].pages.length, 2);
  assert.ok(v.duplicates[0].pages.every((x) => x.pos !== null));
});

// 10. 改版面:阅读顺序(含空白)保持不变
t('改变每面格数保持阅读顺序', () => {
  const s = IMP.createState({ labels: ['1','2',null,'3','4','5','6','7'], layoutKey: '2x2', folds: 'vL_hT', binding: 'L' });
  const before = labels(s);
  const r = IMP.opSetLayout(s, '1x2');
  assert.deepStrictEqual(labels(r), before);
  assert.strictEqual(r.layoutKey, '1x2');
  assert.strictEqual(r.folds, 'vL'); // 自动换成兼容折法
});

// 11. 导出 → 重读 → 逐位对上
t('导出后重读仍能对上', () => {
  const s = IMP.createState({ labels: ['1','2',null,'3','4','5',null,'6'], layoutKey: '2x2', folds: 'vL_hT', binding: 'L', notes: { '4': '色标对位' } });
  const doc = IMP.exportDoc(s, '测试导出');
  const json = JSON.parse(JSON.stringify(doc)); // 模拟落盘再读
  const r = IMP.importDoc(json);
  assert.strictEqual(r.match, true, r.mismatches.join(';'));
  assert.deepStrictEqual(labels(r.state), labels(s));
  assert.strictEqual(r.state.pages.find((p) => p.label === '4').note, '色标对位');
});

// 12. 导入坏文件要报错
t('坏文件拒绝导入', () => {
  assert.throws(() => IMP.importDoc({ hello: 1 }), /不是本工具/);
  const s = IMP.createState({ labels: ['1','2','3','4'], layoutKey: '1x2', folds: 'vL', binding: 'L' });
  const doc = IMP.exportDoc(s);
  doc.reading[1].label = '99'; // 篡改
  const r = IMP.importDoc(doc);
  assert.strictEqual(r.match, false);
  assert.ok(r.mismatches.length > 0);
});

console.log(passed + ' passed');
