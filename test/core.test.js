/*
 * 纯逻辑测试：node test/core.test.js
 * 不依赖任何第三方库。
 */
const assert = require('assert');
const TW = require('../js/core.js');

const tests = [];
function test(name, fn) {
  tests.push({ name: name, fn: fn });
}

function play(actions, rows, cols) {
  return TW.replay(actions, rows, cols).doc;
}

// 1. 打字、前进、回格、换行与光标指示
test('打字后光标前进一格，层落在原格', function () {
  const s = TW.createState(2, 5);
  TW.applyAction(s, { type: 'type', ch: 'a' });
  assert.deepStrictEqual(s.grid[0][0].layers, ['a']);
  assert.deepStrictEqual(s.pos, { r: 0, c: 1 });
});

test('回格只挪位置不改层；回格到行首响铃且位置不动', function () {
  const s = TW.createState(2, 5);
  TW.applyAction(s, { type: 'type', ch: 'a' });
  TW.applyAction(s, { type: 'back' });
  assert.deepStrictEqual(s.pos, { r: 0, c: 0 });
  assert.deepStrictEqual(s.grid[0][0].layers, ['a']);

  const r = TW.applyAction(s, { type: 'back' });
  assert.strictEqual(r.bell, 'back-at-start');
  assert.deepStrictEqual(s.pos, { r: 0, c: 0 });
  assert.strictEqual(s.log.length, 3, '响铃的按键同样进入记录');
});

test('前进到行末响铃；换行回到下一行行首，末行换行响铃', function () {
  const s = TW.createState(2, 3);
  TW.applyAction(s, { type: 'forward' });
  TW.applyAction(s, { type: 'forward' });
  const r = TW.applyAction(s, { type: 'forward' });
  assert.strictEqual(r.bell, 'forward-at-end');
  TW.applyAction(s, { type: 'newline' });
  assert.deepStrictEqual(s.pos, { r: 1, c: 0 });
  const r2 = TW.applyAction(s, { type: 'newline' });
  assert.strictEqual(r2.bell, 'newline-at-end');
});

// 2. 多层：合成与重影
test('同格基底+附加记号 -> 合成符号（两层、单簇）', function () {
  const s = play(TW.SAMPLE_A);
  const info = TW.cellInfo(s.grid[0][0]);
  assert.deepStrictEqual(info.layers, ['a', '̣']);
  assert.strictEqual(info.composed, true);
  assert.strictEqual(info.overstrike, false);
  assert.strictEqual(info.visual, 'a' + '̣');
  assert.strictEqual(s.pos.c, 1, '打字前移、回格退回、再击又前移，光标在格1');
});

test('清掉最上层后只剩 a（下层露出）', function () {
  const s = play(TW.SAMPLE_A);
  TW.applyAction(s, { type: 'back' });
  TW.applyAction(s, { type: 'erase' });
  const info = TW.cellInfo(s.grid[0][0]);
  assert.deepStrictEqual(info.layers, ['a']);
  assert.strictEqual(info.visual, 'a');
  assert.strictEqual(info.composed, false);
});

test('两个基底同格 -> 重影叠印（多簇、非合成）', function () {
  const s = play(TW.SAMPLE_GHOST);
  const info = TW.cellInfo(s.grid[0][0]);
  assert.deepStrictEqual(info.layers, ['x', 'o']);
  assert.strictEqual(info.overstrike, true);
  assert.strictEqual(info.composed, false);
  assert.strictEqual(info.visual, 'x+o');
});

test('空格清除响铃，不产生层', function () {
  const s = TW.createState(1, 3);
  const r = TW.applyAction(s, { type: 'erase' });
  assert.strictEqual(r.bell, 'erase-empty');
  assert.deepStrictEqual(s.grid[0][0].layers, []);
});

test('末列打字：字仍落下但不再前移，并响铃', function () {
  const s = TW.createState(1, 2);
  TW.applyAction(s, { type: 'type', ch: 'a' }); // 落到格0，光标格1
  const r = TW.applyAction(s, { type: 'type', ch: 'b' }); // 格1末列
  assert.strictEqual(r.bell, 'forward-at-end');
  assert.deepStrictEqual(s.grid[0][1].layers, ['b']);
  assert.strictEqual(s.pos.c, 1);
});

// 3. 记录逐步重放：纸面与位置一起变；改中间一键后续按新位置走
test('replay 每一步都给出纸面+光标快照', function () {
  const r = TW.replay(TW.SAMPLE_A);
  assert.strictEqual(r.steps.length, 4, '含第 0 步空纸');
  assert.strictEqual(r.steps[1].grid[0][0].layers.length, 1);
  assert.strictEqual(r.steps[1].pos.c, 1, '打字后光标前移');
  assert.strictEqual(r.steps[2].pos.c, 0, '回格退回');
  assert.strictEqual(r.steps[3].grid[0][0].layers.length, 2);
  assert.strictEqual(r.steps[3].pos.c, 1, '第二击又前移');
});

test('回格改前进：后续字符按新位置落到不同格', function () {
  const before = play(TW.SAMPLE_A);
  const after = play(TW.SAMPLE_B);
  const d = TW.snapshotDiff(before, after);
  assert.ok(d.cells.length >= 2, '至少两格内容不同');
  assert.deepStrictEqual(after.grid[0][0].layers, ['a']);
  assert.deepStrictEqual(after.grid[0][2].layers, ['̣'], '前进多挪一格，点落在格2');
  assert.strictEqual(TW.cellInfo(after.grid[0][2]).visual, '◌' + '̣');
});

// 4. 导出：visual 与 layers 并存；导入与撤销后两种结果对得上
test('导出同时含纸面 visual 与打印层次 layers', function () {
  const s = play(TW.SAMPLE_A);
  const doc = TW.exportDoc(s);
  const cell = doc.cells.find(function (x) {
    return x.r === 0 && x.c === 0;
  });
  assert.strictEqual(cell.visual, 'a' + '̣');
  assert.deepStrictEqual(cell.layers, ['a', '̣']);
  assert.strictEqual(cell.composed, true);
  assert.ok(Array.isArray(doc.log) && doc.log.length === 3);
});

test('导入按 log 重建，与原状态逐格相等，visual 核对无差错', function () {
  const s = play(TW.SAMPLE_GHOST, 2, 6);
  const json = TW.exportDoc(s);
  const r = TW.importDoc(json);
  assert.strictEqual(r.mismatches.length, 0);
  assert.ok(TW.docsEqual(r.doc, s));
});

test('撤销 = 按前缀 log 重放；重开导入 = 完整重放，两者纸面一致', function () {
  const s = play(TW.SAMPLE_A, 2, 6);
  TW.applyAction(s, { type: 'back' });
  TW.applyAction(s, { type: 'erase' }); // 清顶层，露出 a
  const json = TW.exportDoc(s);

  // 重开
  const reopened = TW.importDoc(json).doc;
  // 撤销最后一键：只重放前 4 个动作
  const undone = TW.replay(json.log.slice(0, 4), json.rows, json.cols).doc;
  // 再重做：完整重放
  const redone = TW.replay(json.log, json.rows, json.cols).doc;

  assert.ok(TW.docsEqual(reopened, s));
  assert.ok(TW.docsEqual(redone, s));
  assert.deepStrictEqual(undone.grid[0][0].layers, ['a', '̣']);
  assert.deepStrictEqual(reopened.grid[0][0].layers, ['a']);
});

test('无 log 的文件按 cells.layers 铺层，且能重新推导 visual', function () {
  const r = TW.importDoc({
    rows: 1,
    cols: 4,
    cursor: { r: 0, c: 0 },
    cells: [
      { r: 0, c: 0, visual: 'a' + '̣', layers: ['a', '̣'] },
      { r: 0, c: 1, visual: 'x+o', layers: ['x', 'o'] },
    ],
  });
  assert.strictEqual(r.mismatches.length, 0);
  assert.deepStrictEqual(r.doc.grid[0][0].layers, ['a', '̣']);
  assert.strictEqual(TW.cellInfo(r.doc.grid[0][1]).visual, 'x+o');
});

test('visual 与 layers 对不上时报告差错，不静默吞掉', function () {
  const r = TW.importDoc({
    rows: 1,
    cols: 4,
    cells: [{ r: 0, c: 0, visual: 'z', layers: ['a'] }],
  });
  assert.strictEqual(r.mismatches.length, 1);
  assert.strictEqual(r.mismatches[0].rebuilt, 'a');
});

// 5. 内置样例行为验收
test('样例 A：合成字清顶层剩 a；样例 B：两记号分别落格', function () {
  const a = play(TW.SAMPLE_A);
  assert.strictEqual(TW.cellInfo(a.grid[0][0]).composed, true);
  TW.applyAction(a, { type: 'back' });
  TW.applyAction(a, { type: 'erase' });
  assert.deepStrictEqual(a.grid[0][0].layers, ['a']);

  const b = play(TW.SAMPLE_B);
  assert.deepStrictEqual(b.grid[0][0].layers, ['a']);
  assert.deepStrictEqual(b.grid[0][2].layers, ['̣']);
  assert.strictEqual(b.grid[0][0].layers.length + b.grid[0][2].layers.length, 2);
  assert.strictEqual(b.grid[0][1].layers.length, 0, '中间格空着');
});

let failed = 0;
tests.forEach(function (t) {
  try {
    t.fn();
    console.log('  ✓ ' + t.name);
  } catch (e) {
    failed += 1;
    console.log('  ✗ ' + t.name);
    console.log('    ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n    ') : e));
  }
});
console.log('\n' + (tests.length - failed) + '/' + tests.length + ' 通过');
process.exit(failed ? 1 : 0);
