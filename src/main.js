import './inspection.js';
import { button, node, report, stage } from './ui.js';

const results = node('pre', { id: 'ledger' });
stage.append(results);
let current = 'A';
let complete = 0;
let items = [];

// 每个落点使用固定的签认操作标识：连按、补试、重开都复用同一个标识，
// 服务端据此做幂等去重，回执丢失后重试也只会落到同一条记录上。
const operationOf = key => `sign-${key}`;
// 同一落点正在写入时，后续点击复用同一个请求，绝不再发第二次；
// 按落点分别记账，因此另一个落点的确认不会被一起吞掉。
const inflight = new Map();
// 以服务端落盘记录为准的已签认落点，冷开与每次回执后都重新核对。
const persisted = new Set();

async function post(url, body) {
  const reply = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { ok: reply.ok, ...await reply.json() };
}

async function refresh() {
  const record = await (await fetch('/api/ledger')).json();
  items = record.items;
  persisted.clear();
  for (const item of items) persisted.add(item.key);
  results.textContent = JSON.stringify(items);
  report(`当前 ${current} · 已落盘 ${items.length}`, { current, complete, count: items.length });
  return items;
}

async function lookup(key) {
  const response = await fetch(`/api/result?key=${key}`);
  const result = await response.json();
  results.textContent = `当前 ${current} · ${result.key} · ${response.ok ? '成功' : '失败'}`;
  report(results.textContent, { current, lookupKey: result.key, lookupResult: response.ok ? 'ok' : 'error', complete: ++complete });
}

// 所有签认写入的唯一入口，按落点幂等。
function confirmLanding(key, { lose = false } = {}) {
  if (persisted.has(key)) {
    report(`落点 ${key} 已签认`, { current, complete, skipped: key });
    return Promise.resolve(items);
  }
  const pending = inflight.get(key);
  if (pending) return pending; // 同一落点的快速连按：并入在途请求，不重复发送
  const task = write(key, lose);
  inflight.set(key, task);
  return task.finally(() => inflight.delete(key));
}

async function write(key, lose) {
  try {
    // 固定 operation + dedup：服务端命中 (key, operation) 即不再追加新行。
    const result = await post('/api/write', { keys: [key], key, operation: operationOf(key), dedup: true, lose });
    complete++;
    if (!result.ok) report(`落点 ${key} 未获得回执，按落盘记录核对`, { complete, returned: key, uncertain: 1 });
    else report(result.failed?.length ? `未写入 ${result.failed.join('、')}` : '回执已到', { complete, returned: key });
  } catch (error) {
    // 网络中断等无法确认结果的情况：写入可能已落盘，交给服务端记录核对，
    // 客户端不做任何乐观插入。
    report(`落点 ${key} 回执不明确，按落盘记录核对`, { complete, uncertain: 1 });
  }
  return refresh();
}

button('run', '确认当前记录', () => confirmLanding(current));
button('retry', '补试未确认', () => confirmLanding(current));
button('change', '切到另一记录', () => { current = current === 'A' ? 'B' : 'A'; report(`当前 ${current}`, { current }); });
button('cancel', '取消确认', () => { report('草稿仍在', { cancelled: 1 }); refresh(); });
button('uncertain', '确认后模拟丢回执', () => confirmLanding(current, { lose: true }));
button('lookup', '复查', () => lookup(current));
report('等待签认', { current, count: 0, complete: 0 });
refresh();
