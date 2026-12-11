import './inspection.js';
import { button, field, node, report, stage } from './ui.js';

// 茶筛网更换核对：A（默认地址）与 B（?group=B）是两个独立交接批次。
// 台账只保存各批次的备注、确认、作废和确认流水，按批次隔离；
// 每次写入都以 localStorage 中的最新台账为底做单批次补丁，不再整册覆盖。
const KEY = 'inspection-book';
const GROUPS = ['A', 'B'];
const DEFAULT_VALUE = { A: '原-A', B: '原-B' };
const HISTORY_LIMIT = 50;

const query = new URLSearchParams(location.search);
let selected = query.get('group') === 'B' ? 'B' : 'A';
document.body.dataset.group = selected;

const input = field('edit', '当前点的备注');
const table = node('pre', { id: 'book' });
stage.append(table);

function defaultLedger() {
  return {
    values: { A: DEFAULT_VALUE.A, B: DEFAULT_VALUE.B },
    confirmed: { A: DEFAULT_VALUE.A, B: DEFAULT_VALUE.B },
    void: {},
    history: [],
  };
}

// 读取并收紧持久台账；旧版本里的 6600 条固定样本（source）不再进入台账。
function normalize(raw) {
  const ledger = defaultLedger();
  if (!raw) return ledger;
  try {
    const data = JSON.parse(raw);
    for (const group of GROUPS) {
      if (typeof data?.values?.[group] === 'string') ledger.values[group] = data.values[group];
      if (typeof data?.confirmed?.[group] === 'string') ledger.confirmed[group] = data.confirmed[group];
    }
    if (data?.void && typeof data.void === 'object') {
      for (const group of GROUPS) if (data.void[group] === true) ledger.void[group] = true;
    }
    if (Array.isArray(data.history)) {
      ledger.history = data.history
        .filter(item => item && GROUPS.includes(item.slot) && typeof item.value === 'string')
        .slice(-HISTORY_LIMIT)
        .map(item => ({ slot: item.slot, value: item.value }));
    }
  } catch {
    // 持久记录损坏时回到初始台账，保证页面仍可操作。
  }
  return ledger;
}

let book = normalize(localStorage.getItem(KEY));
const undoStack = { A: [], B: [] };
let lastDraft = book.values[selected] ?? DEFAULT_VALUE[selected];
input.value = lastDraft;

function render() {
  // #book 是持久台账的复查视图：两个批次的状态各自独立、同时可查。
  table.textContent = JSON.stringify({
    selected,
    values: book.values,
    confirmed: book.confirmed,
    void: book.void,
    history: book.history,
  }, null, 2);
  const state = book.void[selected] ? '已作废' : `已确认 ${book.confirmed[selected] ?? '空'}`;
  report(`当前 ${selected} 位交接记录，${state}`, {
    selected,
    confirmed: book.confirmed[selected] ?? '',
    voided: book.void[selected] ? '1' : '0',
  });
  document.body.dataset.group = selected;
}

// 以持久层最新内容为底提交当前批次的改动，杜绝旧窗口内存快照覆盖另一批次。
function commit(mutate) {
  const next = normalize(localStorage.getItem(KEY));
  mutate(next);
  localStorage.setItem(KEY, JSON.stringify(next));
  book = next;
  render();
}

// 其他窗口的台账变更到达后刷新复查视图；输入框未聚焦时才同步草稿，避免打断录入。
window.addEventListener('storage', event => {
  if (event.key !== KEY) return;
  book = normalize(event.newValue);
  render();
  if (document.activeElement !== input) input.value = book.values[selected] ?? '';
});

input.addEventListener('input', () => {
  undoStack[selected].push(lastDraft);
  if (undoStack[selected].length > HISTORY_LIMIT) undoStack[selected].shift();
  lastDraft = input.value;
  commit(view => { view.values[selected] = input.value; });
});

button('run', '确认当前点', () => {
  const value = input.value || book.values[selected] || DEFAULT_VALUE[selected];
  commit(view => {
    view.values[selected] = value;
    view.confirmed[selected] = value;
    delete view.void[selected];
    view.history.push({ slot: selected, value });
    if (view.history.length > HISTORY_LIMIT) view.history = view.history.slice(-HISTORY_LIMIT);
  });
  input.value = value;
  lastDraft = value;
});

button('change', '切到另一点', () => {
  selected = selected === 'A' ? 'B' : 'A';
  const params = new URLSearchParams(location.search);
  params.set('group', selected);
  history.replaceState(null, '', '?' + params.toString());
  undoStack[selected] = undoStack[selected] ?? [];
  lastDraft = book.values[selected] ?? DEFAULT_VALUE[selected];
  input.value = lastDraft;
  render();
});

button('cancel', '作废当前点', () => {
  commit(view => {
    view.void[selected] = true;
    view.values[selected] = '';
  });
  input.value = '';
  lastDraft = '';
  undoStack[selected] = [];
});

button('undo', '撤销本窗最近修改', () => {
  const previous = undoStack[selected].pop();
  if (previous === undefined) return;
  lastDraft = previous;
  input.value = previous;
  commit(view => { view.values[selected] = previous; });
});

render();
