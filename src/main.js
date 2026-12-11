import { config } from './config.js';
import { button, field, node, report, stage } from './ui.js';

const WINDOW = 180;

const wrap = node('div', { class: 'scrollbox' });
const list = node('ol', { id: 'records' });
wrap.append(list);
const detail = node('pre', { id: 'detail', hidden: '' });
stage.append(wrap, detail);

// entries 保存全部条目（含坏行占位），顺序与服务端发出的行一致
const entries = [];
const marked = new Set();
let marks = 0;
let resumed = 0;
let last = 0;
let rejected = 0;
let finished = 0;
let reading = false;
let selected = -1;
let windowStart = 0;
let frameQueued = false;
let listHeight = 0;

new ResizeObserver(() => {
  listHeight = Math.round(list.getBoundingClientRect().height);
}).observe(list);

function emitStatus() {
  report(`接收 ${entries.length - rejected}，异常 ${rejected}`, {
    count: entries.length - rejected, rejected, finished, marks, last, height: listHeight,
  });
}

function renderRow(index) {
  const entry = entries[index];
  const li = node('li');
  li.dataset.index = String(index);
  if (entry.bad) {
    li.classList.add('invalid');
    li.dataset.bad = '1';
    li.textContent = `（异常记录 #${index + 1}）${entry.raw}`;
  } else {
    const row = entry.row;
    li.dataset.id = String(row.id);
    li.dataset.rev = String(row.revision);
    li.textContent = `${row.id} ${row.text} ${row.value}`;
  }
  if (marked.has(index)) li.classList.add('marked');
  if (index === selected) li.classList.add('selected');
  return li;
}

function mountWindow(start) {
  windowStart = start;
  list.replaceChildren(...entries
    .slice(start, start + WINDOW)
    .map((_, offset) => renderRow(start + offset)));
}

function render() {
  // 窗口化增量渲染：每帧只增删窗口边界上的行，绝不整表重建
  const tailStart = Math.max(0, entries.length - WINDOW);
  if (tailStart > windowStart) {
    const removeCount = Math.min(tailStart - windowStart, list.childElementCount);
    for (let i = 0; i < removeCount; i++) list.firstChild.remove();
    windowStart += removeCount;
    if (windowStart < tailStart) mountWindow(tailStart); // 视窗曾被定位到前面，重新对齐尾部
  }
  const atBottom = wrap.scrollHeight - wrap.scrollTop - wrap.clientHeight < 24;
  for (let i = windowStart + list.childElementCount; i < entries.length; i++) {
    list.append(renderRow(i));
  }
  if (atBottom) wrap.scrollTop = wrap.scrollHeight;
  emitStatus();
}

function scheduleRender() {
  if (frameQueued) return;
  frameQueued = true;
  requestAnimationFrame(() => {
    frameQueued = false;
    render();
  });
}

function rowElement(index) {
  return index >= windowStart ? list.children[index - windowStart] ?? null : null;
}

function showDetail(index) {
  const entry = entries[index];
  if (!entry) return;
  detail.hidden = false;
  detail.textContent = entry.bad
    ? `异常记录 #${index + 1}：${entry.raw}`
    : JSON.stringify(entry.row, null, 2);
}

function selectRow(index) {
  if (selected !== index) {
    const previous = rowElement(selected);
    if (previous) previous.classList.remove('selected');
    selected = index;
  }
  const li = rowElement(index);
  if (li) li.classList.add('selected');
  showDetail(index);
}

function toggleMark(index) {
  if (index < 0 || !entries[index]) return;
  if (marked.has(index)) {
    marked.delete(index);
    marks--;
    rowElement(index)?.classList.remove('marked');
  } else {
    marked.add(index);
    marks++;
    rowElement(index)?.classList.add('marked');
  }
  emitStatus();
}

list.addEventListener('click', event => {
  const li = event.target.closest('li');
  if (li && li.dataset.index !== undefined) selectRow(Number(li.dataset.index));
});
list.addEventListener('dblclick', event => {
  const li = event.target.closest('li');
  if (li && li.dataset.index !== undefined) toggleMark(Number(li.dataset.index));
});

function ingest(line) {
  try {
    const row = JSON.parse(line);
    if (!row || typeof row.id !== 'number') throw new Error('bad row');
    entries.push({ row });
    last = row.id;
  } catch (error) {
    // 坏行单独占位提示，不影响前后合法行，也不中断后续接收
    entries.push({ bad: true, raw: line });
    rejected++;
  }
}

async function read() {
  if (reading) return;
  reading = true;
  try {
    const response = await fetch('/api/feed?resume=' + resumed);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let tail = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      // 流式解码，多字节字符跨 chunk 不会乱码
      tail += decoder.decode(value, { stream: true });
      const lines = tail.split('\n');
      tail = lines.pop();
      for (const line of lines) {
        if (line) ingest(line);
      }
      scheduleRender();
    }
    tail += decoder.decode();
    if (config.index !== 0 && tail) ingest(tail);
  } catch (error) {
    rejected++;
  }
  finished++;
  reading = false;
  scheduleRender();
}

button('run', '开始接收', () => read());
button('resume', '断开后续读', () => { resumed = 1; read(); });
button('mark', '标记当前样点', () => {
  const target = selected >= 0 ? selected : entries.length - 1;
  if (!marked.has(target)) toggleMark(target);
});

const jumpInput = field('jump', '定位编号');
jumpInput.type = 'number';
jumpInput.min = '1';
jumpInput.addEventListener('keydown', event => {
  if (event.key !== 'Enter') return;
  const id = Number(jumpInput.value);
  if (!Number.isInteger(id) || id <= 0) return;
  const index = entries.findIndex(entry => !entry.bad && entry.row.id === id);
  if (index < 0) return;
  if (index < windowStart || index >= windowStart + list.childElementCount) {
    mountWindow(Math.max(0, Math.min(index, entries.length - WINDOW)));
  }
  selectRow(index);
  rowElement(index)?.scrollIntoView({ block: 'center' });
});

report('等待接收', { count: 0, rejected, finished, marks, last });
