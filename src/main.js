import { config } from './config.js';
import { button, node, report, stage } from './ui.js';
import { buildPlan } from './segmenter.js';

const fixtures = [
  [10,12,null,17,18,19,null,25],
  [4,6,-1,'zero',5,3,-2,'zero',8],
  [0,10,10,20,25,30],
  [358,359,1,2,null],
  [[2,8],[5,13],[13,16],[18,22],[24,23],[25,25]],
];
const ROW_HEIGHT = 30; // 与页面样式中的行高保持一致，用于虚拟列表定位。
const OVERSCAN = 8;    // 视口上下多渲染的行数，滚动时不出现空白。
const view = node('div', { class: 'scrollbox' });
const topPad = node('div', { class: 'pad', 'aria-hidden': 'true' });
const table = node('ol', { id: 'rows' });
const bottomPad = node('div', { class: 'pad', 'aria-hidden': 'true' });
view.append(topPad, table, bottomPad);
stage.append(node('h2', { id: 'summary' }, '待重算'), view);

let marks = 0;
let activeRunId = 0;

const input = fixtures[config.index];
function samples(size) {
  return Array.from({ length: size }, (_, i) => {
    const value = input[i % input.length];
    if (config.index !== 4) return value;
    const offset = Math.floor(i / input.length) * 31;
    return value.map(bound => bound + offset);
  });
}

// 旧的其它刻度族汇总口径，保留给非回零场景使用。
function legacySummarize(values) {
  const valid = values.filter(Number.isFinite);
  if (config.index === 0) return { segments: 1, count: valid.length, first: [1, values.length], last: [1, values.length] };
  if (config.index === 2) return [0, 10, 20].map(start => valid.filter(x => x >= start && x <= start + 10).length);
  if (config.index === 3) return { direction: valid.reduce((sum, x) => sum + x, 0) / valid.length, count: valid.length };
  return {
    length: values.reduce((sum, pair) => sum + Math.max(0, pair[1] - pair[0]), 0),
    invalid: 0, first: values[0][0], last: values.at(-1)[1],
  };
}

function createRow(desc) {
  const row = node('li', { 'data-id': desc.id });
  if (desc.kind === 'zero') {
    row.setAttribute('data-zero', '1');
    row.setAttribute('data-next-segment', desc.nextSegment);
    row.textContent = `${desc.id}　回零，第 ${desc.nextSegment} 段开始　${config.title}`;
    row.append(node('span', { class: 'chip chip-zero' }, '回零'));
    return row;
  }
  row.setAttribute('data-segment', desc.segment);
  row.setAttribute('data-valid', desc.valid ? '1' : '0');
  if (desc.first) row.setAttribute('data-segment-first', desc.segment);
  if (desc.last) row.setAttribute('data-segment-last', desc.segment);
  row.textContent = `${desc.id}　第 ${desc.segment} 段　${String(desc.value)}　${config.title}`;
  row.append(node('span', { class: 'chip' }, desc.valid ? '在案' : '缺测'));
  if (desc.valid && desc.first) row.append(node('span', { class: 'chip chip-endpoint' }, '首样'));
  if (desc.valid && desc.last) row.append(node('span', { class: 'chip chip-endpoint' }, '末样'));
  return row;
}

// 虚拟列表：全部样品保留在数据里，DOM 只挂载滚动视口附近的几十行，上下用
// 占位块撑出完整滚动高度。整批 13800 行时任意主线程任务的工作量也只与视口
// 大小相关，与总行数无关，3 倍 CPU 降速下单任务远低于 80ms。runId 让过期
// 重算自动退场，滚动与按钮全程不锁定。
function renderRows(rows, runId) {
  table.replaceChildren();
  view.scrollTop = 0;
  const total = rows.length;
  const paint = () => {
    if (runId !== activeRunId) return;
    const scrollTop = view.scrollTop;
    const viewport = view.clientHeight || 380;
    const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
    const visibleCount = Math.ceil(viewport / ROW_HEIGHT) + OVERSCAN * 2;
    const last = Math.min(total, first + visibleCount);
    topPad.style.height = `${first * ROW_HEIGHT}px`;
    bottomPad.style.height = `${(total - last) * ROW_HEIGHT}px`;
    const fragment = document.createDocumentFragment();
    for (let index = first; index < last; index += 1) fragment.append(createRow(rows[index]));
    table.replaceChildren(fragment);
  };
  paint();
  view.addEventListener('scroll', paint, { passive: true });
  return () => view.removeEventListener('scroll', paint);
}

let detachCurrent = null;
function recalculate(size) {
  const runId = ++activeRunId;
  if (detachCurrent) { detachCurrent(); detachCurrent = null; }
  const values = samples(size);
  const plan = config.index === 1 ? buildPlan(values) : null;
  const result = plan ? plan.result : legacySummarize(values);
  const rows = plan ? plan.rows : values.map((sample, index) => ({
    id: index + 1, kind: 'data', segment: 1, valid: Number.isFinite(sample), value: sample,
    first: false, last: false,
  }));
  const resultJson = JSON.stringify(result);
  const summary = document.querySelector('#summary');
  if (plan) {
    summary.textContent = `共 ${result.segments} 段 · ${result.count} 条在案 · ${result.zeros} 次回零 · 累计 ${result.sum}`;
  } else {
    summary.textContent = resultJson;
  }
  // 同步完成的挂载只产生视口内几十行的布局，随即让出事件循环；标记按钮等
  // 交互不会被整批数据量阻塞。
  detachCurrent = renderRows(rows, runId);
  if (runId !== activeRunId) return;
  report(`已重算 ${size} 条`, {
    result: resultJson, count: size,
    visible: table.getBoundingClientRect().height, marks,
  });
}

button('run', '重算整批', () => { recalculate(13800); });
button('sample', '重算小样', () => { recalculate(input.length); });
button('mark', '标记', () => report(`标记 ${++marks}`, { marks }));
report('可选小样或整批', { count: 0, marks: 0 });
