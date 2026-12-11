import { button, node, report, stage } from './ui.js';

const wrap = node('div', { class: 'scrollbox' });
const list = node('ol', { id: 'records' });
wrap.append(list);
stage.append(wrap);
const detail = node('p', { id: 'detail', 'aria-live': 'polite' });
stage.append(detail);

// 每条标注按“编号 + 修订”唯一；同一条重复到达只保留一次，修订不同则各自保留。
const records = new Map();
const pendingRows = [];
const keyOf = row => `${row.id}#${row.revision}`;
const WINDOW = 140;
const MOUNT_BUDGET = 400;

let marks = 0;
let resumed = 0;
let rejected = 0;
let finished = 0;
let receiving = false;
let lastId = 0;
let listHeight = 0;
let rafHandle = 0;
let flushTimer = 0;

new ResizeObserver(entries => {
  listHeight = Math.round(entries[0].contentRect.height);
}).observe(list);

function renderStatus() {
  report(`接收 ${records.size}，异常 ${rejected}`, {
    count: records.size, rejected, finished, marks, last: lastId, height: listHeight,
  });
}

function makeRow(row) {
  return node('li', { 'data-id': row.id, 'data-rev': row.revision },
    `${row.id} ${row.text} ${row.value}`);
}

function trimWindow() {
  while (list.children.length > WINDOW) list.firstElementChild.remove();
}

function flush() {
  rafHandle = 0;
  if (flushTimer) { clearInterval(flushTimer); flushTimer = 0; }
  if (!pendingRows.length) return;
  // 每帧只挂载预算内的新行，超出的留到下一帧；窗口外旧行摘除，避免全量重建。
  const fragment = document.createDocumentFragment();
  const batch = pendingRows.splice(0, MOUNT_BUDGET);
  for (const row of batch) fragment.append(row.__node);
  const pinned = wrap.scrollHeight - wrap.scrollTop - wrap.clientHeight < 2;
  list.append(fragment);
  trimWindow();
  if (pinned) wrap.scrollTop = wrap.scrollHeight;
  renderStatus();
  if (pendingRows.length) scheduleRender();
}

function scheduleRender() {
  if (rafHandle) return;
  rafHandle = requestAnimationFrame(flush);
  // 后台标签页不触发 rAF 时的兜底，保证接收结束后画面一定能刷新。
  flushTimer = setInterval(() => { if (!rafHandle) flush(); }, 200);
}

function ingest(row) {
  if (!row || typeof row.id !== 'number' || typeof row.text !== 'string') {
    rejected++;
    return;
  }
  const key = keyOf(row);
  if (records.has(key)) return;
  row.__node = makeRow(row);
  records.set(key, row);
  pendingRows.push(row);
  lastId = row.id;
}

async function read() {
  if (receiving) return;
  receiving = true;
  const response = await fetch('/api/feed?resume=' + resumed);
  // 同一个 decoder 跨 chunk 复用，stream: true 让多字节字符在传输段边界处保持完整。
  const decoder = new TextDecoder('utf-8');
  const reader = response.body.getReader();
  let tail = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const part = decoder.decode(value, { stream: true });
      const lines = (tail + part).split('\n');
      tail = lines.pop();
      for (const line of lines) {
        if (!line) continue;
        try {
          ingest(JSON.parse(line));
        } catch (error) {
          // 单条坏行只计异常，不中断整批接收。
          rejected++;
        }
      }
      scheduleRender();
    }
    const rest = decoder.decode();
    if (tail || rest) {
      for (const line of (tail + rest).split('\n')) {
        if (!line) continue;
        try {
          ingest(JSON.parse(line));
        } catch (error) {
          rejected++;
        }
      }
    }
  } catch (error) {
    rejected++;
  } finally {
    reader.releaseLock();
  }
  finished++;
  receiving = false;
  flush();
  renderStatus();
}

list.addEventListener('click', event => {
  const item = event.target.closest('li');
  if (!item) return;
  const row = records.get(`${item.dataset.id}#${item.dataset.rev}`);
  if (row) detail.textContent = `编号 ${row.id}（修订 ${row.revision}）：${row.text}，读数 ${row.value}`;
});

button('run', '开始接收', () => { read(); });
button('resume', '断开后续读', () => { resumed = 1; read(); });
button('mark', '标记当前样点', () => { marks++; renderStatus(); });
report('等待接收', { count: 0, rejected, finished, marks, last: lastId });
