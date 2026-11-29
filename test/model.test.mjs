import test from 'node:test';
import assert from 'node:assert/strict';
import { clustersOf } from '../src/segment.js';
import { EditorModel } from '../src/model.js';

const NASAL = '̃'; // 鼻化
const VOICELESS = '̥'; // 清化

test('基本符号 + 组合标记算一个字组', () => {
  assert.deepEqual(clustersOf(`k${NASAL}`), [`k${NASAL}`]);
});

test('多标记同字仍是一个字组', () => {
  assert.deepEqual(clustersOf(`n${VOICELESS}${NASAL}`), [`n${VOICELESS}${NASAL}`]);
});

test('尾随修饰符(送气/长音)并入前一字组', () => {
  assert.deepEqual(clustersOf('kʰ'), ['kʰ']);
  assert.deepEqual(clustersOf('iː'), ['iː']);
  assert.deepEqual(clustersOf('pʰiː'), ['pʰ', 'iː']);
});

test('重音符号与普通空格各自成组', () => {
  assert.deepEqual(clustersOf('ˈkæt'), ['ˈ', 'k', 'æ', 't']);
  assert.deepEqual(clustersOf('ˈsiː ˈjuː'), ['ˈ', 's', 'iː', ' ', 'ˈ', 'j', 'uː']);
});

test('退格一次删掉完整字组(基本符号+全部标记)', () => {
  const m = new EditorModel(`n${VOICELESS}${NASAL}`);
  m.moveEnd();
  m.backspace();
  assert.equal(m.text, '');
});

test('左右移动按字组走,不拆散标记', () => {
  const m = new EditorModel(`a${NASAL}b`);
  m.moveEnd(); // 2
  m.move(-1);
  assert.equal(m.head, 1); // 落在 ã 与 b 之间
  m.move(-1);
  assert.equal(m.head, 0);
});

test('附加标记加到光标前的字组上', () => {
  const m = new EditorModel('ka');
  m.moveEnd();
  const r = m.attachMark(NASAL);
  assert.equal(r.ok, true);
  assert.equal(m.text, `ka${NASAL}`);
  assert.equal(m.clusters.length, 2);
});

test('附加送气(占位修饰字母)后仍是一个字组', () => {
  const m = new EditorModel('k');
  m.moveEnd();
  m.attachMark('ʰ');
  assert.deepEqual(m.clusters, ['kʰ']);
});

test('光标前是空格或行首时拒绝附加', () => {
  const m = new EditorModel('a ');
  m.moveEnd();
  assert.equal(m.attachMark(NASAL).ok, false);
  const m2 = new EditorModel('a');
  assert.equal(m2.attachMark(NASAL).ok, false);
});

test('选中替换不波及两侧字组', () => {
  const m = new EditorModel(`æ${NASAL} b`);
  // 选中中间的空格(下标 1)
  m.anchor = 1;
  m.head = 2;
  m.insertText('iː');
  assert.equal(m.text, `æ${NASAL}iːb`);
  assert.deepEqual(m.clusters, [`æ${NASAL}`, 'iː', 'b']);
});

test('批量预览列出可处理与跳过的位置', () => {
  const m = new EditorModel(`p a p${NASAL}`);
  m.selectAll();
  const items = m.previewBatch(NASAL);
  assert.equal(items.length, 5);
  assert.deepEqual(items.map((i) => i.ok), [true, false, true, false, false]);
  assert.equal(items[1].reason, '空格,跳过');
  assert.equal(items[4].reason, '已有该标记,跳过');
});

test('批量应用后撤销一次恢复原文和选区', () => {
  const m = new EditorModel('p a p');
  m.anchor = 0;
  m.head = 5; // 全选
  const n = m.applyBatch(NASAL);
  assert.equal(n, 3);
  assert.equal(m.text, `p${NASAL} a${NASAL} p${NASAL}`);
  assert.equal(m.selStart, 0);
  assert.equal(m.selEnd, 5); // 选区保留
  assert.equal(m.undo(), true);
  assert.equal(m.text, 'p a p');
  assert.equal(m.anchor, 0);
  assert.equal(m.head, 5); // 选区也恢复
});

test('导出后再加载,可见文本一致', () => {
  const m = new EditorModel(`ˈkʰæt̚ hæ${NASAL}nd n${VOICELESS}${NASAL}`);
  const json = m.exportJSON();
  const m2 = new EditorModel();
  const v = m2.importJSON(json);
  assert.equal(m2.text, m.text);
  assert.equal(m2.clusters.join(''), m.text); // 可见文本 = 字组拼接
  assert.equal(v.joinsBack, true);
  assert.deepEqual(m2.clusters, m.clusters);
});

test('导入结果可撤销恢复原状', () => {
  const m = new EditorModel('abc');
  m.moveEnd();
  m.importJSON(JSON.stringify({ app: 'ipa-trainer', version: 1, text: 'ˈθɪŋk' }));
  assert.equal(m.text, 'ˈθɪŋk');
  m.undo();
  assert.equal(m.text, 'abc');
});

test('输入法组合结束后一次性插入,不重复', () => {
  const m = new EditorModel('');
  m.insertText('cha'); // 模拟 compositionend 后的一次性插入
  assert.equal(m.text, 'cha');
  assert.equal(m.clusters.length, 3);
});

test('非法导入数据抛错且不改原文', () => {
  const m = new EditorModel('abc');
  assert.throws(() => m.importJSON('{"foo":1}'));
  assert.equal(m.text, 'abc');
});
