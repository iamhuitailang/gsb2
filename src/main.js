import { button, field, node, report, stage } from './ui.js';

const summary = node('p', { id: 'summary' }, '待重算');
const view = node('div', { class: 'scrollbox' });
const table = node('ol', { id: 'rows', 'aria-label': '样品明细' });
const exportView = node('section', { id: 'export', hidden: '' });
const samples = field('sample-id', '样品号');
samples.type = 'number';
samples.value = '3';
view.append(table);
stage.append(summary, view, exportView);

let scope = 'full';
let chosenRevision = 'original';
let displayed = null;
let exportRows = null;
const marks = new Set();

function summarize(rows) {
  const valid = rows.filter(row => Number.isFinite(row.value));
  const endpoints = valid.length ? [valid[0].id, valid.at(-1).id] : null;
  return { segments: valid.length ? 1 : 0, count: valid.length, first: endpoints, last: endpoints };
}

function show(snapshot) {
  const stats = summarize(snapshot.rows);
  summary.textContent = JSON.stringify(stats);
  summary.dataset.revision = snapshot.revision;
  const fragment = document.createDocumentFragment();
  for (const row of snapshot.rows) {
    const text = row.value === null ? '缺测' : String(row.value);
    fragment.append(node('li', { 'data-id': row.id }, `${row.id}　${text}${marks.has(row.id) ? '　已标记' : ''}`));
  }
  table.replaceChildren(fragment);
  table.dataset.revision = snapshot.revision;
  displayed = snapshot;
  report(`已重算 · ${snapshot.revision}`, {
    revision: snapshot.revision,
    count: stats.count,
    scrollHeight: view.scrollHeight,
  });
  if (!exportView.hidden) exportRows = snapshot.rows;
}

async function recalculate() {
  const params = new URLSearchParams({ scope, revision: chosenRevision });
  report(`读取 · ${chosenRevision}`);
  try {
    const response = await fetch('/api/samples?' + params);
    if (!response.ok) throw new Error('无法取得该版样品');
    show(await response.json());
  } catch (error) {
    report(error.message);
  }
}

button('run', '重算整批', () => { scope = 'full'; return recalculate(); });
button('sample', '重算小样', () => { scope = 'small'; return recalculate(); });
button('supplement', '补登3号', () => { chosenRevision = 'supplement'; return recalculate(); });
button('withdraw', '撤回补登', () => { chosenRevision = 'withdrawn'; return recalculate(); });
button('find', '查样品', () => table.querySelector(`[data-id="${Number(samples.value)}"]`)?.scrollIntoView({ block: 'nearest' }));
button('mark', '标记样品', () => {
  const id = Number(samples.value);
  if (!displayed || id < 1 || id > displayed.rows.length) return;
  marks.add(id);
  const row = table.querySelector(`[data-id="${id}"]`);
  if (row && !row.textContent.includes('已标记')) row.textContent += '　已标记';
  report(`已标记 ${id}`);
});
button('open-export', '打开导出', () => {
  if (!displayed) return;
  exportRows = displayed.rows;
  exportView.hidden = false;
  exportView.textContent = `导出修订：${displayed.revision}`;
});
button('download', '下载当前导出', () => {
  if (!exportRows) return;
  const csv = ['样品号,酸度', ...exportRows.map(row => `${row.id},${row.value ?? ''}`)].join('\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = node('a', { href: url, download: '酸度复核.csv' });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
report('可选小样或整批');
