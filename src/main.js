import './inspection.js';
import { button, node, report, stage } from './ui.js';
import { registerCurrentRecord } from './records.js';

const results = node('pre', { id: 'ledger' });
stage.append(results);
const KEYS = ['A', 'B'];
let current = 'A';
let counter = 0;
let complete = 0;

// 每个截面各自维护确认与复查状态；各自的序号单调递增，迟到回包按序号作废，
// 任何一个修订的失败都无法抹掉另一个修订已成功的提示。
const state = Object.fromEntries(KEYS.map(key => [key, ({
  writeSeq: 0, lookupSeq: 0, write: 'idle', lookup: 'idle',
})]));
// 复查在途去重：同一截面在途期间重复点击复用同一个请求
const inflight = new Map();

registerCurrentRecord(() => current);

async function post(url, body) {
  const reply = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { ok: reply.ok, ...await reply.json().catch(() => ({})) };
}

function describe(phase, value) {
  if (value === 'ok') return `${phase}成功`;
  if (value === 'error') return `${phase}失败`;
  if (value === 'pending') return `${phase}中`;
  return '';
}

function render() {
  const s = state[current];
  const parts = [`当前 ${current}`];
  const write = describe('确认', s.write);
  const lookup = describe('复查', s.lookup);
  if (write) parts.push(write);
  if (lookup) parts.push(lookup);
  if (!write && !lookup) parts.push('等待签认');
  report(parts.join(' · '), { current, complete });
  results.textContent = JSON.stringify(KEYS.map(key => ({ key, 确认: state[key].write, 复查: state[key].lookup })));
}

// 服务端 ledger 是持久化事实来源：只按落盘结果升级为成功，不做降级
async function refreshLedger() {
  const record = await (await fetch('/api/ledger')).json();
  results.textContent = JSON.stringify(record.items);
  for (const item of record.items) {
    if (state[item.key]) state[item.key].write = 'ok';
  }
  render();
  return record.items.length;
}

async function save() {
  const key = current;
  const s = state[key];
  const seq = ++s.writeSeq;
  const operation = 'attempt-' + (++counter);
  s.write = 'pending';
  render();
  let result;
  try {
    result = await post('/api/write', { keys: [key], key, operation });
  } catch {
    result = { ok: false };
  }
  if (seq !== s.writeSeq) return; // 同截面已有更新的确认，本回包作废
  s.write = result.ok && !result.failed?.length ? 'ok' : 'error';
  complete++;
  render();
  await refreshLedger();
}

function lookup(key) {
  const pending = inflight.get(key);
  if (pending) return pending; // 在途相同复查合并，不再发起业务查询
  const s = state[key];
  const seq = ++s.lookupSeq;
  s.lookup = 'pending';
  render();
  const task = (async () => {
    let ok = false;
    try {
      const response = await fetch(`/api/result?key=${key}`);
      await response.json().catch(() => ({}));
      ok = response.ok;
    } catch {
      ok = false;
    }
    inflight.delete(key);
    if (seq !== s.lookupSeq) return; // 迟到回包不得覆盖任何截面的现有提示
    s.lookup = ok ? 'ok' : 'error';
    complete++;
    render();
  })();
  inflight.set(key, task);
  return task;
}

button('run', '确认当前记录', () => { void save(); });
button('change', '切到另一记录', () => {
  current = current === 'A' ? 'B' : 'A';
  render();
});
button('cancel', '取消确认', () => {
  report('草稿仍在', { current, cancelled: 1 });
  void refreshLedger();
});
button('retry', '补试未确认', () => { void save(); });
button('uncertain', '确认后模拟丢回执', async () => {
  const key = current;
  const operation = 'attempt-' + (++counter);
  await post('/api/write', { key, operation, lose: true }).catch(() => {});
  report('未获得回执', { current, uncertain: 1 });
  await refreshLedger(); // 服务端可能已落盘，以 ledger 为准对齐
});
button('lookup', '复查', () => { void lookup(current); });

// 冷开只拉当前记录相关状态，并与重开后的持久结果保持一致
await refreshLedger();
render();
