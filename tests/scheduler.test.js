/**
 * scheduler.test.js — 调度器取消语义与分块让步测试。
 * 运行：node tests/scheduler.test.js
 */
import assert from 'node:assert/strict';
import { ReflowScheduler, processInChunks, yieldToBrowser } from '../src/engine/scheduler.js';

let passed = 0;
function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => { passed += 1; console.log(`  ✓ ${name}`); })
    .catch((err) => { console.error(`  ✗ ${name}`); console.error(err); process.exitCode = 1; });
}

await test('新任务会使旧任务失效，旧结果被丢弃（抖动安全）', async () => {
  const sch = new ReflowScheduler();
  const events = [];
  sch.schedule(async (signal) => {
    await yieldToBrowser();
    return signal.cancelled ? 'stale' : 'first';
  }, { onDone: (r) => events.push(['done1', r]), onCancel: (r) => events.push(['cancel1', r]) });

  sch.schedule(async () => {
    await yieldToBrowser();
    return 'second';
  }, { onDone: (r) => events.push(['done2', r]), onCancel: () => events.push(['cancel2']) });

  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(events, [['cancel1', 'stale'], ['done2', 'second']]);
});

await test('cancel() 后任务在让步点退出，不触发 onDone', async () => {
  const sch = new ReflowScheduler();
  let doneCalled = false;
  sch.schedule(async (signal) => {
    await yieldToBrowser(); // 等 cancel() 生效后再进入处理循环
    await processInChunks(Array.from({ length: 100 }), 5, signal, () => {});
    return 'finished';
  }, { onDone: () => { doneCalled = true; } });
  sch.cancel();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(doneCalled, false);
});

await test('processInChunks 处理全部元素且保持顺序', async () => {
  const sch = new ReflowScheduler();
  let token;
  const result = await new Promise((resolve) => {
    sch.schedule(async (signal) => {
      const out = [];
      const ok = await processInChunks([1, 2, 3, 4, 5, 6, 7], 3, signal, (x) => out.push(x * 10));
      resolve({ ok, out });
    }, { onDone: (r) => {} });
    token = sch.token;
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.out, [10, 20, 30, 40, 50, 60, 70]);
  sch.cancel();
});

await test('被取消的 processInChunks 返回 false 且不再处理后续元素', async () => {
  const sch = new ReflowScheduler();
  const out = [];
  const p = new Promise((resolve) => {
    sch.schedule(async (signal) => {
      const ok = await processInChunks(Array.from({ length: 40 }, (_, i) => i), 2, signal, (x) => out.push(x));
      resolve(ok);
    }, { onDone: () => {} });
  });
  sch.cancel();
  const ok = await p;
  assert.equal(ok, false);
  assert.ok(out.length < 40);
});

console.log(`\n${passed} 个调度器测试通过`);
if (process.exitCode) console.error('存在失败用例');
