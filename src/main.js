import './inspection.js';
import { button, node, report, stage } from './ui.js';

const main = node('p', { id: 'primary' }, '正栏等待读取');
const side = node('p', { id: 'secondary' }, '附栏等待读取');
stage.append(main, side);

let chosen = 'A';
let runs = 0;
// 每个栏位只接受最近一次请求的回包，慢响应晚到也不能覆盖当前样本。
const latestSeq = { primary: 0, secondary: 0 };

async function readPart(group, part) {
  try {
    const response = await fetch(`/api/read?group=${encodeURIComponent(group)}&part=${part}`);
    const data = await response.json().catch(() => ({}));
    return { ok: response.ok, ...data, group: data.group ?? group, part: data.part ?? part };
  } catch {
    return { ok: false, group, part };
  }
}

function renderPrimary(record) {
  main.dataset.group = record.group;
  main.dataset.state = record.empty ? 'empty' : 'confirmed';
  main.textContent = record.empty
    ? `${record.group} / R${record.revision} / 本段为空`
    : `${record.group} / R${record.revision} / ${record.value}`;
}

function renderSecondary(record) {
  side.dataset.group = record.group;
  if (!record.ok) {
    side.dataset.state = 'error';
    side.textContent = '附栏读取失败，可点「重试附栏」';
    return;
  }
  // 空段只描述附栏自身，绝不清掉主栏已经确认的原值。
  side.dataset.state = record.empty ? 'empty' : 'ok';
  side.textContent = record.empty
    ? `${record.group} / R${record.revision} / 本段为空`
    : `${record.group} / R${record.revision} / ${record.value}`;
}

function isCurrent(kind, seq, group, record) {
  return latestSeq[kind] === seq && (record.group == null || record.group === group);
}

// 同一样本的两项读取在同一个同步执行段内发起，起点相差只有毫秒级。
function loadGroup(group) {
  const primarySeq = ++latestSeq.primary;
  const secondarySeq = ++latestSeq.secondary;
  stage.dataset.group = group;
  report(`正在读取样本 ${group}…`, { chosen: group, runs });

  let pending = 2;
  const settle = () => {
    pending -= 1;
    if (pending > 0) return;
    runs += 1;
    report(`当前 ${chosen}，完成 ${runs} 组`, { chosen, runs });
  };

  readPart(group, 'primary').then(record => {
    if (isCurrent('primary', primarySeq, group, record)) renderPrimary(record);
    settle();
  });
  readPart(group, 'secondary').then(record => {
    if (isCurrent('secondary', secondarySeq, group, record)) renderSecondary(record);
    settle();
  });
}

// 重试只重新读取附栏，主栏已确认的值保持不动。
function retrySecondary(group) {
  const seq = ++latestSeq.secondary;
  stage.dataset.group = group;
  report(`正在重试样本 ${group} 的附栏…`, { chosen: group, runs });
  readPart(group, 'secondary').then(record => {
    if (isCurrent('secondary', seq, group, record)) renderSecondary(record);
    runs += 1;
    report(`当前 ${chosen}，完成 ${runs} 组`, { chosen, runs });
  });
}

// 切换当前样本：同步各视图共用的样本编号，并通知校准依据面板跟随。
function switchSample(group) {
  chosen = group;
  document.body.dataset.group = group;
  stage.dataset.group = group;
  window.dispatchEvent(new CustomEvent('sample-change', { detail: { group } }));
}

document.body.dataset.group = chosen;
stage.dataset.group = chosen;

button('run', '读取本组', () => loadGroup(chosen));
button('change', '切到下一组', () => {
  switchSample(chosen === 'A' ? 'B' : 'A');
  loadGroup(chosen);
});
button('retry', '重试附栏', () => retrySecondary(chosen));
report('等待开始', { chosen, runs });
