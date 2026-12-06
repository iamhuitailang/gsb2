/* 纯 Node 测试：node test/model.test.js（无依赖） */
const assert = require('assert');
const M = require('../js/model.js');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('  ✓ ' + name);
}

let s = M.createSampleState();

test('固定样例：「吹」甲部跨第3、4拍，乙部跨第4、5拍', () => {
  const chui = s.syllables.find((x) => x.text === '吹');
  assert.deepStrictEqual(chui.anchors.A, ['a3', 'a4']);
  assert.deepStrictEqual(chui.anchors.B, ['b4', 'b5']);
  assert.strictEqual(M.anchorRangeText(s, 'A', chui.anchors.A).text, '第3～5拍');
  assert.strictEqual(M.anchorRangeText(s, 'B', chui.anchors.B).text, '第4～6拍');
});

test('歌词锚定音 id：甲部第2拍后插入半拍，下游词跟着音走，乙部不动', () => {
  const beforeA = s.voices.A.cells.map((c) => c.id);
  const beforeB = s.voices.B.cells.map((c) => c.id);
  const s2 = M.insertCell(s, 'A', 1, { beats: 0.5, type: 'rest' });
  // 甲部多了一格，乙部长度与顺序完全不变
  assert.strictEqual(s2.voices.A.cells.length, beforeA.length + 1);
  assert.deepStrictEqual(s2.voices.B.cells.map((c) => c.id), beforeB);
  // 「春」仍锚 a1，「吹」仍锚 a3,a4（锚的是 id，不是下标）
  const chui = s2.syllables.find((x) => x.text === '吹');
  assert.deepStrictEqual(chui.anchors.A, ['a3', 'a4']);
  // 但 a3 的拍号后移了半拍：现在从第 3.5 拍开始
  assert.strictEqual(M.cellBeatLabel(s2, 'A', 'a3'), '3.5');
  // 乙部拍号不受影响
  assert.strictEqual(M.cellBeatLabel(s2, 'B', 'b4'), '4');
});

test('要求5：删掉甲部第4拍(a4)后，乙部不变；「吹」剩 a3 且仍可从第3拍找回', () => {
  const s3 = M.deleteCell(s, 'A', 'a4');
  const chui = s3.syllables.find((x) => x.text === '吹');
  // 剪掉词下的一个音后显示词剩下的对应范围
  assert.deepStrictEqual(chui.anchors.A, ['a3']);
  assert.strictEqual(M.anchorRangeText(s3, 'A', chui.anchors.A).text, '第3拍');
  // 乙部原样
  assert.deepStrictEqual(chui.anchors.B, ['b4', 'b5']);
  assert.strictEqual(s3.voices.B.cells.length, s.voices.B.cells.length);
  // 从第3拍（a3）能反查回「吹」
  const hits = M.syllablesAt(s3, 'A', 'a3').map((x) => x.text);
  assert.deepStrictEqual(hits, ['吹']);
  // 「吹」不是孤儿（乙部还有锚点，共享关系保留）
  assert.strictEqual(M.isOrphan(chui), false);
});

test('私字唯一锚点被剪 -> 孤儿进缺字托盘，不自动拿旁边的字填', () => {
  const s4 = M.deleteCell(s, 'A', 'a9'); // 甲部独唱「亮」
  const liang = s4.syllables.find((x) => x.text === '亮');
  assert.deepStrictEqual(liang.anchors.A, []);
  assert.strictEqual(M.isOrphan(liang), true);
  // 原位置现在是 a10 休止 / a11 空缺唱音，不会出现「亮」字
  assert.deepStrictEqual(M.syllablesAt(s4, 'A', 'a11'), []);
});

test('共享字在一声部缺锚点：显式空缺，不从另一声部抄字', () => {
  const luo = s.syllables.find((x) => x.text === '啰');
  assert.deepStrictEqual(luo.anchors.B, []);
  assert.strictEqual(M.gapCells(s, 'B').some((c) => c.id === 'b8'), false); // b8 有「哩」
  // 乙部缺字位由渲染层按共享 key 画空缺，模型层保证 anchors.B 为空数组
  assert.ok(luo.shared && Array.isArray(luo.anchors.B));
});

test('同一音上两个小字：a7 同时有「哩」「啰」', () => {
  const hits = M.syllablesAt(s, 'A', 'a7').map((x) => x.text);
  assert.deepStrictEqual(hits, ['哩', '啰']);
});

test('移动后段：甲部尾段移动，「啊」与乙部 b13 的共享关系不断', () => {
  const a = s.syllables.find((x) => x.text === '啊');
  const s5 = M.moveSegment(s, 'A', 9, 3, 11); // 尾段挪到末尾
  const a2 = s5.syllables.find((x) => x.text === '啊');
  assert.strictEqual(a2.id, a.id);
  assert.deepStrictEqual(a2.anchors.A, ['a12']);
  assert.deepStrictEqual(a2.anchors.B, ['b13']);
  assert.strictEqual(a2.shared, true);
});

test('单独改对齐：「花」在甲部平移一拍（a5->a6）不影响乙部', () => {
  const hua = s.syllables.find((x) => x.text === '花');
  const s6 = M.shiftSyllableAnchors(s, hua.id, 'A', 1);
  const hua2 = s6.syllables.find((x) => x.id === hua.id);
  assert.deepStrictEqual(hua2.anchors.A, ['a6']);
  assert.deepStrictEqual(hua2.anchors.B, ['b6']);
  // 越界平移被拒绝
  const s7 = M.shiftSyllableAnchors(s, hua.id, 'A', -99);
  assert.deepStrictEqual(s7.syllables.find((x) => x.id === hua.id).anchors.A, ['a5']);
});

test('改一个声部的拍格绝不触碰另一声部的任何单元格', () => {
  const snapB = JSON.stringify(s.voices.B.cells);
  const s8 = M.insertCell(M.deleteCell(s, 'A', 'a2'), 'A', 0, { beats: 0.5 });
  assert.strictEqual(JSON.stringify(s8.voices.B.cells), snapB);
});

test('缺字查询：甲部 a11 是唱音但无词，应列为空缺；休止符不算', () => {
  const gaps = M.gapCells(s, 'A').map((c) => c.id);
  assert.ok(gaps.includes('a11'));
  assert.ok(!gaps.includes('a10')); // a10 是休止
});

console.log(`\n${passed} 项全部通过`);
