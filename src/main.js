const zoneSelect = document.querySelector('#zone');
const roster = document.querySelector('#roster');
const selection = document.querySelector('#selected');

const check = [
  ['S-1', '2026-03-08T06:30:00Z'], ['S-2', '2026-03-08T07:30:00Z'],
  ['F-1', '2026-11-01T05:30:00Z'], ['F-2', '2026-11-01T06:30:00Z'],
];
const slots = Array.from({ length: 2396 }, (_, index) => [
  `V-${index + 1}`, new Date(Date.UTC(2026, 11, 9, 21, index * 10)).toISOString(),
]);

// 每条记录以实际时刻（epoch）为唯一事实来源，三个时区只是同一份时刻的不同显示。
const records = [...check, ...slots]
  .map(([id, iso]) => ({ id, epoch: Date.parse(iso) }))
  .sort((a, b) => (a.epoch - b.epoch) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

let selectedId = null;

// ---- 按时区缓存的 Intl 格式化器（DST 规则由 ICU 提供，不再使用写死偏移） ----
const dateFormatters = new Map();
const partFormatters = new Map();
function dateFormatter(timeZone) {
  let formatter = dateFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone, year: '2-digit', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    dateFormatters.set(timeZone, formatter);
  }
  return formatter;
}
function partsFormatter(timeZone) {
  let formatter = partFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    });
    partFormatters.set(timeZone, formatter);
  }
  return formatter;
}
// 由“该时刻在目标时区的墙钟时间”反推 UTC 偏移，秋季重复的当地时间因此可区分。
function offsetLabel(timeZone, epoch) {
  const values = {};
  for (const part of partsFormatter(timeZone).formatToParts(new Date(epoch))) {
    if (part.type !== 'literal') values[part.type] = part.value;
  }
  const wallHour = Number(values.hour) === 24 ? 0 : Number(values.hour);
  const wallEpoch = Date.UTC(
    Number(values.year), Number(values.month) - 1, Number(values.day),
    wallHour, Number(values.minute), Number(values.second),
  );
  const offsetMinutes = Math.round((wallEpoch - epoch) / 60000);
  const sign = offsetMinutes < 0 ? '-' : '+';
  const abs = Math.abs(offsetMinutes);
  const hh = String(Math.floor(abs / 60)).padStart(2, '0');
  const mm = String(abs % 60).padStart(2, '0');
  return `GMT${sign}${hh}:${mm}`;
}
function labelFor(timeZone, record) {
  return `${dateFormatter(timeZone).format(record.epoch)} ${offsetLabel(timeZone, record.epoch)}`;
}

// ---- 分片渲染：行只构建一次，切区只更新时间文本，单个任务限时 ----
const TIME_BUDGET_MS = 10;
const MAX_ROWS_PER_TASK = 150;
const timeElements = new Array(records.length);
let builtCount = 0;
let updatedCount = 0; // [0, updatedCount) 已与 currentZone 一致
let currentZone = zoneSelect.value;
let workerScheduled = false;
// 每个分片通过 MessageChannel 让出宏任务，保证切区不产生长任务（不依赖 rIC 的合并时机）。
const channel = new MessageChannel();
function ensureWorker() {
  if (workerScheduled) return;
  workerScheduled = true;
  channel.port1.postMessage(null);
}
channel.port2.onmessage = runWorker;
function runWorker() {
  workerScheduled = false;
  const startedAt = performance.now();
  let rows = 0;
  while (rows < MAX_ROWS_PER_TASK && performance.now() - startedAt < TIME_BUDGET_MS) {
    if (builtCount < records.length) {
      const record = records[builtCount];
      const row = document.createElement('div');
      const button = document.createElement('button');
      button.dataset.id = record.id;
      button.setAttribute('aria-selected', 'false');
      button.textContent = record.id;
      const time = document.createElement('time');
      time.textContent = labelFor(currentZone, record);
      row.append(button, document.createTextNode(' '), time);
      roster.append(row);
      timeElements[builtCount] = time;
      builtCount += 1;
    } else if (updatedCount < builtCount) {
      timeElements[updatedCount].textContent = labelFor(currentZone, records[updatedCount]);
      updatedCount += 1;
    } else {
      break;
    }
    rows += 1;
  }
  // 自检：真实 JS 执行时长与分片数，供性能验证读取
  self.__rosterChunkMs = Math.max(self.__rosterChunkMs ?? 0, performance.now() - startedAt);
  self.__rosterChunkCount = (self.__rosterChunkCount ?? 0) + 1;
  if (builtCount < records.length || updatedCount < builtCount) ensureWorker();
}

// ---- 选中态按记录 id 保存，与索引、排序、时区无关 ----
function renderSelection() {
  selection.textContent = selectedId ?? '未选中';
  for (const button of roster.querySelectorAll('button[aria-selected="true"]')) {
    button.setAttribute('aria-selected', 'false');
  }
  if (selectedId) {
    const button = roster.querySelector(`button[data-id="${CSS.escape(selectedId)}"]`);
    if (button) button.setAttribute('aria-selected', 'true');
  }
}
function select(id) {
  selectedId = id;
  renderSelection();
}
roster.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-id]');
  if (button && roster.contains(button)) select(button.dataset.id);
});

// 快速连切：每次仅重置更新游标，工作流始终收敛到最后选择的时区，DOM 不重建。
zoneSelect.addEventListener('change', () => {
  currentZone = zoneSelect.value;
  updatedCount = 0;
  ensureWorker();
});

ensureWorker();
renderSelection();
