import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const serverPath = join(dirname(fileURLToPath(import.meta.url)), 'server.mjs');
const dir = mkdtempSync(join(tmpdir(), 'history-'));
const journal = join(dir, 'journal.ndjson');

let child;
let base;

async function start() {
  child = spawn(process.execPath, [serverPath], {
    env: {...process.env, PORT: '0', JOURNAL: journal},
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  base = await new Promise((resolve, reject) => {
    child.stdout.once('data', chunk => resolve(chunk.toString().trim()));
    child.once('exit', code => reject(new Error(`服务退出 ${code}`)));
  });
}
async function stop() {
  if (!child || child.exitCode !== null) return;
  child.kill();
  await new Promise(resolve => child.once('exit', resolve));
}
const get = async query => {
  const res = await fetch(`${base}/history?${query}`);
  return {status: res.status, body: await res.json()};
};
const postEdit = async edit => {
  const res = await fetch(`${base}/edits`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({edit, page: 1}),
  });
  assert.equal(res.status, 201);
  return res.json();
};

before(start);
after(async () => {
  await stop();
  rmSync(dir, {recursive: true, force: true});
});

test('一轮续读的可见末尾固定，追加不进入旧轮，新轮可见追加，两轮互不干扰', async () => {
  const first = await get('limit=128');
  assert.equal(first.status, 200);
  const through = first.body.through;
  assert.equal(through, 680000);
  assert.equal(first.body.rows.length, 128);
  assert.equal(first.body.next, 128);
  assert.equal(first.body.done, false);

  const appended = await postEdit('续读期间追加的修订');
  assert.equal(appended.seq, through + 1);

  // 旧轮续页：顺序、末条、完成标志逐页一致，看不到追加。
  const page2 = await get(`after=128&limit=128&through=${through}`);
  assert.equal(page2.body.through, through);
  assert.deepEqual(page2.body.rows.map(r => r.seq), Array.from({length: 128}, (_, i) => 129 + i));
  assert.equal(page2.body.next, 256);
  assert.equal(page2.body.done, false);

  const tail = await get(`after=${through - 5}&limit=128&through=${through}`);
  assert.equal(tail.body.rows.length, 5);
  assert.equal(tail.body.rows.at(-1).seq, through);
  assert.equal(tail.body.next, through);
  assert.equal(tail.body.done, true);

  const pastEnd = await get(`after=${through}&limit=128&through=${through}`);
  assert.deepEqual(pastEnd.body.rows, []);
  assert.equal(pastEnd.body.next, through);
  assert.equal(pastEnd.body.done, true);

  // 新轮（不带 through）能看到已保存的追加，与旧轮同时独立续读。
  const fresh = await get(`after=${through - 2}&limit=128`);
  assert.equal(fresh.body.through, through + 1);
  assert.deepEqual(fresh.body.rows.map(r => r.seq), [through - 1, through, through + 1]);
  assert.equal(fresh.body.rows.at(-1).edit, '续读期间追加的修订');
  assert.equal(fresh.body.done, true);

  const oldAgain = await get(`after=${through - 2}&limit=128&through=${through}`);
  assert.deepEqual(oldAgain.body.rows.map(r => r.seq), [through - 1, through]);
  assert.equal(oldAgain.body.done, true);
});

test('游标错误可辨，合法页大小可用', async () => {
  const total = (await get('limit=1')).body.through;
  const cases = [
    [`after=${total + 1}`, '游标超出范围'],
    [`through=${total + 1}`, '续读基准超出当前末尾'],
    ['after=10&through=5', '游标越过续读基准'],
    ['limit=0', '页大小超出范围'],
    ['limit=129', '页大小超出范围'],
    ['limit=abc', '参数无效'],
    ['after=-1', '参数无效'],
    ['through=1.5', '参数无效'],
  ];
  for (const [query, message] of cases) {
    const {status, body} = await get(query);
    assert.equal(status, 400, query);
    assert.equal(body.error, message, query);
  }
  for (const limit of [1, 32, 128]) {
    const {status, body} = await get(`limit=${limit}`);
    assert.equal(status, 200);
    assert.equal(body.rows.length, limit);
  }
});

test('追加落盘，重启后新轮可见、旧轮基准仍有效', async () => {
  const before1 = (await get('limit=1')).body.through;
  const appended = await postEdit('重启前追加的修订');
  assert.equal(appended.seq, before1 + 1);
  await stop();
  await start();
  const fresh = await get(`after=${before1}&limit=128`);
  assert.equal(fresh.body.through, before1 + 1);
  assert.equal(fresh.body.rows.at(-1).edit, '重启前追加的修订');
  const oldRound = await get(`after=${before1 - 3}&limit=128&through=${before1}`);
  assert.equal(oldRound.status, 200);
  assert.equal(oldRound.body.rows.at(-1).seq, before1);
  assert.equal(oldRound.body.done, true);
});

test('六路并行续读，后续页 P95 不超过 15 毫秒', async () => {
  const lanes = 6;
  const pagesPerLane = 200;
  const limit = 128;
  const first = await get('limit=1');
  const through = first.body.through;
  const latencies = [];
  await Promise.all(Array.from({length: lanes}, async (_, lane) => {
    let after = lane * pagesPerLane * limit;
    for (let i = 0; i < pagesPerLane; i++) {
      const started = performance.now();
      const res = await fetch(`${base}/history?after=${after}&limit=${limit}&through=${through}`);
      latencies.push(performance.now() - started);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.rows[0].seq, after + 1);
      assert.equal(body.next, after + limit);
      after = body.next;
    }
  }));
  latencies.sort((a, b) => a - b);
  const p95 = latencies[Math.ceil(latencies.length * 0.95) - 1];
  console.log(`六路并行续读 ${latencies.length} 页，P95 = ${p95.toFixed(2)} ms`);
  assert.ok(p95 <= 15, `P95 ${p95} ms 超过 15 ms`);
});
