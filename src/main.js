import { config } from './config.js';
import { button, node, report, stage } from './ui.js';

const fixtures = [
  [10,12,null,17,18,19,null,25],
  [4,6,-1,'zero',5,3,-2,'zero',8],
  [0,10,10,20,25,30],
  [358,359,1,2,null],
  [[2,8],[5,13],[13,16],[18,22],[24,23],[25,25]],
];
const view = node('div', { class: 'scrollbox' });
// 虚拟列表：外层滚动容器固定，spacer 撑出整批高度，ol 窗口只承载视口附近的行。
const table = node('div', { id:'rows' });
const spacer = node('div', { class: 'v-spacer' });
const rowWindow = node('ol', { class: 'v-window' });
table.append(spacer, rowWindow);
view.append(table);
const ruler = node('p', { id: 'ruler' }, '仪器箱签 C1 0–9 / C2 10–19 / C3 20–30');
stage.append(ruler, node('h2', {id:'summary'},'待重算'),view);

// 标尺上的箱号：C1 [0,10)、C2 [10,20) 为半开区间，压线读数只进左边相邻箱；
// 末箱 C3 [20,30] 右端闭合，满刻度 30 不会丢。
const bins = [
  { code: 'C1', low: 0, high: 10, closed: false },
  { code: 'C2', low: 10, high: 20, closed: false },
  { code: 'C3', low: 20, high: 30, closed: true },
];
const CHUNK = 300;          // 每片解锁的样品条数
const OVERSCAN = 8;         // 视口上下各多渲染的行数
let marks = 0;
let runSeq = 0;
// 当前这一轮已就绪（可被窗口渲染）的条数与总条数；DOM 只挂视口窗口，数据按序号即时复算。
let committed = 0;
let totalSize = 0;
let rowHeight = 28;

const input = fixtures[config.index];
// 按序号即时取值，不一次性铺开整批数组，避免重算时产生大块待回收内存。
function sampleAt(i) {
  const value = input[i % input.length];
  if (config.index !== 4) return value;
  const offset = Math.floor(i / input.length) * 31;
  return value.map(bound => bound + offset);
}

// 单遍归类：每条样品至多落入一个箱，缺测与越界单独计数，不参与任何箱。
function summarize(size) {
  const stats = bins.map(bin => ({ ...bin, count: 0, firstId: null, firstValue: null, lastId: null, lastValue: null }));
  let invalid = 0;
  for (let i = 0; i < size; i++) {
    const value = sampleAt(i);
    if (!Number.isFinite(value)) { invalid++; continue; }
    let hit = -1;
    for (let b = 0; b < stats.length; b++) {
      const bin = stats[b];
      if (value >= bin.low && (bin.closed ? value <= bin.high : value < bin.high)) { hit = b; break; }
    }
    if (hit === -1) { invalid++; continue; }
    const bin = stats[hit];
    if (bin.count === 0) { bin.firstId = i + 1; bin.firstValue = value; }
    bin.lastId = i + 1;
    bin.lastValue = value;
    bin.count++;
  }
  return {
    bins: stats.map(({ code, low, high, closed, count, firstId, firstValue, lastId, lastValue }) => ({
      code, range: closed ? `${low}–${high}(含满刻度)` : `${low}–${high - 1}`,
      count, first: [firstId, firstValue], last: [lastId, lastValue],
    })),
    total: size,
    binned: stats.reduce((sum, bin) => sum + bin.count, 0),
    invalid,
  };
}

// 与汇总同一条归类路径：渲染时逐笔重新判定箱号，小样与整批规则天然一致。
function binOf(value) {
  if (!Number.isFinite(value)) return null;
  for (const bin of bins) {
    if (value >= bin.low && (bin.closed ? value <= bin.high : value < bin.high)) return bin.code;
  }
  return null;
}

function createRow(i) {
  const value = sampleAt(i);
  const binCode = binOf(value);
  const id = i + 1;
  const state = binCode ? `在案 · ${binCode}` : (value === null ? '缺测' : '越界');
  const row = node('li', { 'data-id': String(id), class: 'v-row' }, `${id}　${String(value)}　${config.title}`);
  if (binCode) row.setAttribute('data-bin', binCode);
  row.append(node('span', { class: 'chip' }, state));
  return row;
}

// 依据滚动位置只渲染视口窗口内（含 overscan）的行，DOM 规模与总条数无关。
function paintWindow() {
  if (totalSize === 0) { rowWindow.replaceChildren(); return; }
  const scrollTop = view.scrollTop;
  const viewH = view.clientHeight || 380;
  let first = Math.floor(scrollTop / rowHeight) - OVERSCAN;
  let last = Math.ceil((scrollTop + viewH) / rowHeight) + OVERSCAN;
  first = Math.max(0, first);
  last = Math.min(committed, last);
  if (last <= first) { rowWindow.replaceChildren(); return; }
  const fragment = new DocumentFragment();
  for (let i = first; i < last; i++) fragment.append(createRow(i));
  rowWindow.style.transform = `translateY(${first * rowHeight}px)`;
  rowWindow.replaceChildren(fragment);
}
let rafPending = false;
view.addEventListener('scroll', () => {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => { rafPending = false; paintWindow(); });
});

async function recalculate(size) {
  const seq = ++runSeq;
  totalSize = size;
  committed = 0;
  view.scrollTop = 0;
  table.setAttribute('data-total', String(size));
  const result = summarize(size);
  const resultText = JSON.stringify(result);
  document.querySelector('#summary').textContent = resultText;
  spacer.style.height = `${size * rowHeight}px`;
  rowWindow.replaceChildren();
  report(`重算中 0/${size} 条`, { result: resultText, count: size, marks });
  // 分片“解锁”数据：每片只触发一次窗口重绘，挂载的节点数恒定在视口量级。
  for (let done = 0; done < size; done += CHUNK) {
    if (seq !== runSeq) return; // 新一轮重算已开始，本轮结果作废
    committed = Math.min(done + CHUNK, size);
    paintWindow();
    report(`重算中 ${committed}/${size} 条`, { result: resultText, count: size, marks });
    // 每片让出一次主线程，标记按钮与输入事件可在片间插队。
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  if (seq !== runSeq) return;
  committed = size;
  paintWindow();
  report(`已重算 ${size} 条`, { result: resultText, count: size, visible: view.clientHeight, marks });
}

button('run','重算整批',()=>{ void recalculate(13800); });
button('sample','重算小样',()=>{ void recalculate(input.length); });
button('mark','标记',()=>report(`标记 ${++marks}`,{marks}));
report('可选小样或整批',{count:0,marks:0});
