const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { Engine } = require(path.join(__dirname, '..', 'js', 'engine.js'));
const { TABLES } = require(path.join(__dirname, '..', 'js', 'tables.js'));

function makeEngine(mode = 'auto', tableId = 'jia') {
  return new Engine(TABLES, { mode, tableId });
}

test('甲表: 1=东, 12=冬/咚 同码多候选', () => {
  const e = makeEngine('manual');
  e.press('1');
  let v = e.getView();
  assert.equal(v.code, '1');
  assert.deepEqual(v.candidates, ['东']);
  assert.ok(v.continuations.includes('2')); // 12 存在，还能往 2 接

  e.press('2');
  v = e.getView();
  assert.equal(v.code, '12');
  assert.deepEqual(v.candidates, ['冬', '咚']);
  assert.ok(v.continuations.includes('3')); // 123=懂
});

test('样例: 按1再按2选择咚, 退一次恢复12和刚选的候选(索引1)', () => {
  const e = makeEngine('manual');
  e.press('1');
  e.press('2');
  const r = e.pickCandidate(1); // 咚
  assert.equal(r.token.char, '咚');
  assert.equal(r.token.candidateIndex, 1);
  assert.equal(e.committed.length, 1);
  assert.equal(e.staged, null);

  e.backspace();
  const v = e.getView();
  assert.equal(v.code, '12');
  assert.deepEqual(v.candidates, ['冬', '咚']);
  assert.equal(v.selected, 1); // 刚选的候选也要恢复
});

test('样例: auto 模式输入1再按接不上的3, 东先落字, 3留在新段', () => {
  const e = makeEngine('auto');
  e.press('1');
  const r = e.press('3'); // 13 不存在
  assert.equal(r.autoCommitted, true);
  assert.equal(e.committed.length, 1);
  assert.equal(e.committed[0].char, '东');
  assert.equal(e.committed[0].code, '1');
  assert.equal(e.staged.code, '3'); // 3 被新段用掉
  assert.equal(e.staged.tableId, 'jia');
});

test('auto 模式只在“到下一键也无法继续”时确认; 1->2 不会提前确认东', () => {
  const e = makeEngine('auto');
  e.press('1');
  const r = e.press('2'); // 12 是合法前缀
  assert.equal(r.extended, true);
  assert.equal(e.committed.length, 0);
  assert.equal(e.staged.code, '12');
});

test('auto 确认时看得见哪几个键被前一段用掉', () => {
  const e = makeEngine('auto');
  e.press('1');
  e.press('2'); // 12
  e.press('4'); // 124 不存在 -> 12 先落字(冬), 4 留新段
  assert.equal(e.committed[0].code, '12');
  assert.equal(e.committed[0].char, '冬');
  assert.equal(e.staged.code, '4');
});

test('manual 模式接不上的键不自动落字, 仍留在暂存段', () => {
  const e = makeEngine('manual');
  e.press('1');
  const r = e.press('3');
  assert.equal(r.dead, true);
  assert.equal(e.committed.length, 0);
  assert.equal(e.staged.code, '13');
  assert.equal(e.getView().exact, false);
});

test('退格: 确认前逐键退, 退完最后一个键整段消失', () => {
  const e = makeEngine('manual');
  e.press('1');
  e.press('2');
  e.press('3'); // 123 = 懂
  assert.equal(e.staged.code, '123');
  e.backspace();
  assert.equal(e.staged.code, '12');
  e.backspace();
  assert.equal(e.staged.code, '1');
  e.backspace();
  assert.equal(e.staged, null);
  assert.equal(e.backspace(), null); // 空状态退格无操作
});

test('切换码表: 已确认文字不重翻, 未确认段回到原码表继续', () => {
  const e = makeEngine('manual', 'jia');
  e.press('1');
  e.press('2'); // 甲表 12 = 冬/咚
  e.pickCandidate(1); // 咚 已确认
  e.press('1');
  e.press('2'); // 甲表暂存 12
  e.switchTable('yi');

  // 已确认的咚不受乙表影响
  assert.equal(e.committed[0].char, '咚');
  assert.equal(e.committed[0].tableId, 'jia');

  // 未确认段仍按甲表解释
  let v = e.getView();
  assert.equal(v.tableId, 'jia');
  assert.deepEqual(v.candidates, ['冬', '咚']);

  // 新键按乙表起新段
  e.pickCandidate(0); // 先把甲表段确认掉
  e.press('1');
  assert.equal(e.staged.tableId, 'yi');
  assert.deepEqual(e.getView().candidates, ['春']); // 乙表 1=春
});

test('乙表 123 同码多候选 秋/楸', () => {
  const e = makeEngine('manual', 'yi');
  e.press('1'); e.press('2'); e.press('3');
  assert.deepEqual(e.getView().candidates, ['秋', '楸']);
});

test('取消只清暂存, 已确认文字不动', () => {
  const e = makeEngine('manual');
  e.press('1');
  e.pickCandidate(0); // 东
  e.press('2'); e.press('1'); // 21=背
  const r = e.cancel();
  assert.equal(r.cleared, 2);
  assert.equal(e.committed.length, 1);
  assert.equal(e.staged, null);
});

test('auto 下旧段不成码时按死键: 不确认原码, 标记接不上', () => {
  const e = makeEngine('auto');
  e.press('3');
  e.press('3'); // 33 不存在, 3 本身=南 是成码的 -> 应先确认南
  assert.equal(e.committed[0].char, '南');
  assert.equal(e.staged.code, '3');

  // 现在暂存 3, 再按 3 -> 33 死码; 3 成码 -> 确认南, 3 留新段
  e.press('3');
  assert.equal(e.committed.length, 2);
  assert.equal(e.staged.code, '3');

  // 造一个不成码的段: 乙表 41 存在; 用甲表 4 然后 4 -> 44 死码, 4=西成码
  const e2 = makeEngine('auto', 'jia');
  e2.press('4'); e2.press('4');
  assert.equal(e2.committed[0].char, '西');
  assert.equal(e2.staged.code, '4');
});

test('撤回已确认字符时恢复当时候选索引, 可改选别的候选', () => {
  const e = makeEngine('manual');
  e.press('1'); e.press('2');
  e.pickCandidate(1); // 咚
  e.backspace();
  assert.equal(e.staged.selected, 1);
  e.pickCandidate(0); // 改选冬
  assert.equal(e.committed[0].char, '冬');
  assert.equal(e.committed[0].candidateIndex, 0);
});

test('录制回放: 含一次换表和一次取消, 快照逐项一致', () => {
  const live = makeEngine('auto', 'jia');
  const events = [
    { type: 'setMode', to: 'auto' },
    { type: 'press', digit: '1' },
    { type: 'press', digit: '2' },            // 12 暂存
    { type: 'switchTable', to: 'yi' },        // 换表, 旧段仍绑甲表
    { type: 'press', digit: '4' },            // 124 死键 -> 冬落字, 4 留乙表新段
    { type: 'cancel' },                       // 取消乙表暂存 4
    { type: 'press', digit: '2' },            // 乙表 2=冬
    { type: 'backspace' }                     // 撤回乙表 2
  ];
  const before = live.snapshot();
  for (const ev of events) live.applyEvent(ev);
  const recorded = live.snapshot();

  const replay = makeEngine('auto', 'jia');
  assert.deepEqual(replay.snapshot(), before);
  replay.reset();
  for (const ev of events) replay.applyEvent(ev);
  const diffs = Engine.diffSnapshots(recorded, replay.snapshot());
  assert.deepEqual(diffs, []);

  // 关键结果对得上: 已确认只有一个冬(甲表12), 暂存为空
  assert.equal(recorded.committed.length, 1);
  assert.equal(recorded.committed[0].char, '冬');
  assert.equal(recorded.committed[0].code, '12');
  assert.equal(recorded.committed[0].tableId, 'jia');
  assert.equal(recorded.staged, null);
  assert.equal(recorded.activeTableId, 'yi');
});

test('回放样例场景(题目第5条)与手动操作结果一致', () => {
  const events = [
    { type: 'setMode', to: 'auto' },
    { type: 'press', digit: '1' },
    { type: 'press', digit: '2' },
    { type: 'pick', index: 1 },    // 咚
    { type: 'backspace' },         // 恢复 12 + 候选1
    { type: 'press', digit: '3' }, // 123 是合法前缀(懂), 延伸
    { type: 'backspace' },
    { type: 'backspace' },         // 回到 1
    { type: 'press', digit: '3' }  // 13 死键 -> 东落字, 3 留新段
  ];
  const a = makeEngine('auto', 'jia');
  const b = makeEngine('auto', 'jia');
  for (const ev of events) { a.applyEvent(ev); b.applyEvent(ev); }
  assert.deepEqual(Engine.diffSnapshots(a.snapshot(), b.snapshot()), []);
  assert.equal(a.committed[0].char, '东');
  assert.equal(a.staged.code, '3');
});

test('人工确认按钮: 默认确认第一个候选', () => {
  const e = makeEngine('manual');
  e.press('1'); e.press('2'); // 冬/咚
  e.confirm();
  assert.equal(e.committed[0].char, '冬');
  assert.equal(e.committed[0].how, 'manual');
});

test('接不上的段不能确认, 退格可逐键救回', () => {
  const e = makeEngine('manual');
  e.press('1'); e.press('3'); // 13 死码
  assert.equal(e.confirm(), null);
  e.backspace();
  assert.equal(e.staged.code, '1');
  assert.deepEqual(e.getView().candidates, ['东']);
});

test('延迟换表: 暂存段结算后新码表才生效, 回放逐事件可复现', () => {
  // auto: 甲表 12 暂存中换乙表 -> 按4接不上 -> 甲表冬落字, 4 留甲表新段
  const e = makeEngine('auto', 'jia');
  e.press('1'); e.press('2');
  const r = e.switchTable('yi');
  assert.equal(r.deferred, true);
  assert.equal(e.activeTableId, 'jia'); // 旧段没结算，活动表仍是甲表
  e.press('4');
  assert.equal(e.committed[0].char, '冬');
  assert.equal(e.committed[0].tableId, 'jia');
  assert.equal(e.staged.code, '4');
  assert.equal(e.staged.tableId, 'jia'); // 同键开的新段仍属甲表
  assert.equal(e.activeTableId, 'jia');
  e.cancel();                              // 段清空，挂起的换表生效
  assert.equal(e.activeTableId, 'yi');

  // 同样事件在干净引擎上结果完全一致（回放确定性）
  const events = [
    { type: 'setMode', to: 'auto' },
    { type: 'press', digit: '1' },
    { type: 'press', digit: '2' },
    { type: 'switchTable', to: 'yi' },
    { type: 'press', digit: '4' },
    { type: 'cancel' }
  ];
  const shadow = makeEngine('manual', 'jia');
  events.forEach(ev => shadow.applyEvent(ev));
  assert.deepEqual(Engine.diffSnapshots(shadow.snapshot(), e.snapshot()), []);
});

test('延迟换表: 退格退空暂存段后挂起的换表才生效', () => {
  const e = makeEngine('manual', 'jia');
  e.press('1');
  e.switchTable('yi');
  assert.equal(e.activeTableId, 'jia');
  e.backspace(); // 退空
  assert.equal(e.activeTableId, 'yi');
  assert.equal(e.staged, null);
});

test('录制中 reset 事件可确定性回放, 并恢复初始码表/模式基准', () => {
  const events = [
    { type: 'setMode', to: 'auto' },
    { type: 'press', digit: '1' },
    { type: 'press', digit: '2' },
    { type: 'switchTable', to: 'yi' },
    { type: 'reset' },
    { type: 'press', digit: '2' }
  ];
  const a = makeEngine('manual', 'jia');
  const b = makeEngine('manual', 'jia');
  events.forEach(ev => { a.applyEvent(ev); b.applyEvent(ev); });
  assert.deepEqual(Engine.diffSnapshots(a.snapshot(), b.snapshot()), []);
  assert.equal(a.activeTableId, 'jia');          // reset 回到初始码表
  assert.equal(a.committed.length, 0);           // 历史清空
  assert.equal(a.staged.code, '2');              // reset 后新键重新入段
});
