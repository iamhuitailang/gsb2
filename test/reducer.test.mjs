import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const R = require('../js/reducer.js');
const A = R.actions;

function run(actions) {
  let s = R.initialState();
  for (const a of actions) s = R.reducer(s, typeof a === 'function' ? a(s) : a);
  assert.deepEqual(R.checkInvariants(s), [], '不变量检查失败: ' + R.checkInvariants(s).join('；'));
  return s;
}

test('举手入队、重复举手被拦截且队列不重复', () => {
  const s = run([A.raise('p2'), A.raise('p3'), A.raise('p4'), A.raise('p3')]);
  assert.deepEqual(s.queue, ['p2', 'p3', 'p4']);
  assert.equal(s.log.at(-1).kind, 'blocked');
  assert.equal(new Set(s.queue).size, s.queue.length);
});

test('下一位消费举手，发言中举手被拦截', () => {
  const s = run([A.raise('p2'), A.raise('p3'), A.nextSpeaker(), A.raise('p2')]);
  assert.equal(s.current, 'p2');
  assert.deepEqual(s.queue, ['p3']);
  assert.equal(s.hands.p2, undefined);
  assert.equal(s.log.at(-1).kind, 'blocked');
});

test('撤销后重新举手获得新代号，迟到的旧代号撤销不能撤掉新举手', () => {
  let s = run([A.raise('p3')]);
  const oldId = s.hands.p3.handId;
  s = R.reducer(s, A.lower('p3', oldId));
  assert.equal(s.hands.p3, undefined);
  s = R.reducer(s, A.raise('p3'));
  const newId = s.hands.p3.handId;
  assert.notEqual(oldId, newId);

  const before = s.seq;
  s = R.reducer(s, A.lower('p3', oldId)); // 旧视图迟到撤销
  assert.equal(s.seq, before + 1); // 拦截也留痕
  assert.equal(s.log.at(-1).kind, 'blocked');
  assert.ok(s.hands.p3, '新举手必须仍然有效');
  assert.equal(s.hands.p3.handId, newId);
  assert.deepEqual(s.queue, ['p3']);

  s = R.reducer(s, A.lower('p3', newId)); // 正确代号可正常撤销
  assert.equal(s.hands.p3, undefined);
  assert.deepEqual(s.queue, []);
});

test('插话保留原发言人位置，结束后正确回到原人', () => {
  const s = run([
    A.raise('p2'), A.raise('p3'), A.raise('p4'),
    A.nextSpeaker(), // p2 发言
    A.interrupt('p5'), // p5 插话，p2 保留
  ]);
  assert.equal(s.current, 'p2');
  assert.equal(s.interrupt, 'p5');
  assert.equal(s.pausedSpeaker, 'p2');
  assert.deepEqual(s.queue, ['p3', 'p4']);

  const blocked = R.reducer(s, A.nextSpeaker()); // 插话中不能推进
  assert.equal(blocked.log.at(-1).kind, 'blocked');
  assert.equal(blocked.current, 'p2');

  const ended = R.reducer(s, A.endInterrupt());
  assert.equal(ended.interrupt, null);
  assert.equal(ended.pausedSpeaker, null);
  assert.equal(ended.current, 'p2');
  assert.deepEqual(ended.queue, ['p3', 'p4']);
});

test('插话人若本在等待队列，移出后不会在等待中出现两次', () => {
  const s = run([
    A.raise('p2'), A.raise('p3'), A.raise('p5'),
    A.nextSpeaker(), // p2
    A.interrupt('p5'),
  ]);
  assert.equal(s.interrupt, 'p5');
  assert.ok(!s.queue.includes('p5'));
  assert.deepEqual(s.queue, ['p3']);
  assert.equal(s.hands.p5, undefined);

  const ended = R.reducer(s, A.endInterrupt());
  assert.equal(ended.current, 'p2');
  assert.deepEqual(ended.queue, ['p3']);
});

test('暂停只冻结顺序推进，举手仍可进行；重排预览不影响实际顺序，应用后生效', () => {
  let s = run([
    A.raise('p3'), A.raise('p5'), A.raise('p6'),
    A.setPaused(true),
  ]);
  assert.equal(R.reducer(s, A.nextSpeaker()).log.at(-1).kind, 'blocked');

  s = R.reducer(s, A.raise('p2')); // 暂停期间仍可举手
  assert.deepEqual(s.queue, ['p3', 'p5', 'p6', 'p2']);

  // 未暂停不能开预览
  const notPaused = R.reducer(R.reducer(s, A.setPaused(false)), A.openReorder());
  assert.equal(notPaused.log.at(-1).kind, 'blocked');

  s = R.reducer(s, A.openReorder());
  assert.deepEqual(s.reorder.draft, ['p3', 'p5', 'p6', 'p2']);
  s = R.reducer(s, A.moveReorder(0, 3));
  assert.deepEqual(s.reorder.draft, ['p5', 'p6', 'p2', 'p3']);
  assert.deepEqual(s.queue, ['p3', 'p5', 'p6', 'p2'], '应用前实际顺序不变');

  s = R.reducer(s, A.applyReorder());
  assert.equal(s.reorder, null);
  assert.deepEqual(s.queue, ['p5', 'p6', 'p2', 'p3']);

  s = R.reducer(s, A.setPaused(false));
  s = R.reducer(s, A.nextSpeaker());
  assert.equal(s.current, 'p5');
});

test('预览期间队列变化导致草稿过期时，应用被拒绝', () => {
  let s = run([A.raise('p3'), A.raise('p5'), A.setPaused(true), A.openReorder()]);
  s = R.reducer(s, A.raise('p6')); // 实际队列变化
  s = R.reducer(s, A.applyReorder());
  assert.equal(s.log.at(-1).kind, 'blocked');
  assert.ok(s.reorder, '草稿保留，可取消后重来');
  s = R.reducer(s, A.cancelReorder());
  assert.equal(s.reorder, null);
});

test('重置清空全部状态并留痕', () => {
  const s = run([A.raise('p2'), A.reset()]);
  assert.equal(s.current, null);
  assert.deepEqual(s.queue, []);
  assert.deepEqual(s.hands, {});
  assert.equal(s.log.at(-1).type, 'RESET');
});
