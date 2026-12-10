// 压纹样片附件袋
// 约束:390×680 生产页面,单批 120 张;附件袋打开/滚动期间同时可读的本地预览
// 地址(blob:)最多 40 个。滚出窗口、关闭附件袋或删除超过撤销窗口后立即失效。

const ROW_HEIGHT = 64;        // 与 .row 高度保持一致
const OVERSCAN = 8;           // 上下缓冲行数
const MAX_LIVE_URLS = 40;     // 同时可读 blob 地址硬上限
const UNDO_WINDOW = 2000;     // 删除可撤销窗口(毫秒)

const batchSelect = document.querySelector('#batch');
const scroller = document.querySelector('#attachments');
const spacer = document.querySelector('#scroller-spacer');
const statusEl = document.querySelector('#status');
const undoButton = document.querySelector('#undo');
const addFilesInput = document.querySelector('#files');

// 每批各自持有样片列表与删除撤销状态,批次之间互不影响(允许同名)
const batches = new Map([
  ['A', { items: [], pending: null, timer: null }],
  ['B', { items: [], pending: null, timer: null }],
]);
let nextItemId = 1;

const currentBatch = () => batches.get(batchSelect.value);

// ---- 本地预览地址生命周期管理 ----
// 只有挂载在虚拟窗口里的行才会持有 blob 地址;释放后同一 File 再次进入窗口
// 时会重新创建,因此任何时刻可读地址数都与挂载行数一致。
const liveUrls = new Map(); // itemId -> blob URL
let liveUrlPeak = 0;
let createCount = 0;
let revokeCount = 0;

function acquireUrl(item) {
  let url = liveUrls.get(item.id);
  if (!url) {
    url = URL.createObjectURL(item.file);
    liveUrls.set(item.id, url);
    createCount += 1;
    liveUrlPeak = Math.max(liveUrlPeak, liveUrls.size);
  }
  return url;
}

function releaseUrl(itemId) {
  const url = liveUrls.get(itemId);
  if (!url) return;
  URL.revokeObjectURL(url);
  liveUrls.delete(itemId);
  revokeCount += 1;
}

function releaseAllUrls() {
  for (const itemId of liveUrls.keys()) releaseUrl(itemId);
}

// ---- 虚拟滚动 ----
const mounted = new Map(); // itemId -> 行根节点
let scrollRaf = 0;

function windowRange() {
  const items = currentBatch().items;
  const viewTop = scroller.scrollTop;
  const viewBottom = viewTop + scroller.clientHeight;
  let start = Math.max(0, Math.floor(viewTop / ROW_HEIGHT) - OVERSCAN);
  let end = Math.min(items.length, Math.ceil(viewBottom / ROW_HEIGHT) + OVERSCAN);
  // 硬性兜底:任何情况下挂载行数(=可读预览地址数)不超过上限
  if (end - start > MAX_LIVE_URLS) end = start + MAX_LIVE_URLS;
  return { start, end };
}

function createRow(item, index) {
  const row = document.createElement('div');
  row.className = 'row';
  row.dataset.id = String(item.id);
  row.style.transform = `translateY(${index * ROW_HEIGHT}px)`;

  const thumb = new Image(75, 45);
  thumb.alt = item.file.name;
  thumb.src = acquireUrl(item);

  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = item.file.name;
  name.title = item.file.name;

  const remove = document.createElement('button');
  remove.type = 'button';
  remove.textContent = '删除';
  // 按 item id 在点击时实时定位,避免闭包捕获的索引在增删/滚动复用后过期
  remove.onclick = () => {
    const index = currentBatch().items.findIndex(candidate => candidate.id === item.id);
    if (index !== -1) removeItem(index);
  };

  row.append(thumb, name, remove);
  return row;
}

function reconcileRows() {
  if (scroller.hidden) return; // 附件袋关闭:不持有任何可读预览
  const items = currentBatch().items;
  spacer.style.height = `${items.length * ROW_HEIGHT}px`;
  const { start, end } = windowRange();

  const wanted = new Set();
  for (let index = start; index < end; index += 1) wanted.add(items[index].id);

  // 卸载离开窗口的行并释放其预览地址
  for (const [itemId, row] of mounted) {
    if (!wanted.has(itemId)) {
      row.remove();
      mounted.delete(itemId);
      releaseUrl(itemId);
    }
  }

  // 挂载进入窗口的行
  for (let index = start; index < end; index += 1) {
    const item = items[index];
    let row = mounted.get(item.id);
    if (!row) {
      row = createRow(item, index);
      mounted.set(item.id, row);
      spacer.append(row);
    }
    row.style.transform = `translateY(${index * ROW_HEIGHT}px)`;
  }
}

function scheduleReconcile() {
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0;
    reconcileRows();
  });
}

scroller.addEventListener('scroll', scheduleReconcile, { passive: true });
// 容器尺寸变化(地址栏收起、窗口缩放)后可视区间改变,重新对账
new ResizeObserver(scheduleReconcile).observe(scroller);

// ---- 增删与撤销 ----
function addFiles(fileList) {
  const files = Array.from(fileList);
  if (!files.length) return;
  const batch = currentBatch();
  for (const file of files) {
    batch.items.push({ id: nextItemId++, file });
  }
  statusEl.textContent = `本批现有 ${batch.items.length} 张样片`;
  scroller.scrollTop = 0;
  reconcileRows();
  updateActions();
}

function clearPending(batch) {
  if (batch.timer) clearTimeout(batch.timer);
  batch.timer = null;
  batch.pending = null;
}

function removeItem(index) {
  const batch = currentBatch();
  // 每批同时只保留一次待撤销删除;新的删除先终结上一次,旧预览随即失效
  if (batch.pending) releaseUrl(batch.pending.item.id);
  clearPending(batch);

  const [item] = batch.items.splice(index, 1);
  batch.pending = { item, index };
  statusEl.textContent = '已删除,2 秒内可以撤销';

  batch.timer = setTimeout(() => {
    const current = batch;
    current.timer = null;
    current.pending = null; // 超过窗口:原图不再保留,地址(若仍挂载)立即失效
    releaseUrl(item.id);
    if (currentBatch() === current) {
      statusEl.textContent = '删除已生效';
      updateActions();
    }
  }, UNDO_WINDOW);

  reconcileRows();
  updateActions();
}

function undoRemove() {
  const batch = currentBatch();
  const pending = batch.pending;
  if (!pending) return; // 撤销只作用于当前打开的批次
  clearPending(batch);
  // 恢复原位置与原图(同一个 File 对象,blob 内容不变)
  const index = Math.min(pending.index, batch.items.length);
  batch.items.splice(index, 0, pending.item);
  statusEl.textContent = '已撤销,样片已恢复到原位置';
  reconcileRows();
  updateActions();
}

function updateActions() {
  undoButton.disabled = !currentBatch().pending;
}

// ---- 批次切换 / 附件袋开合 ----
function switchBatch() {
  // 待撤销状态按批保留;当前批没有 pending 时撤销按钮自然禁用
  scroller.scrollTop = 0;
  for (const [, row] of mounted) row.remove();
  mounted.clear();
  releaseAllUrls();
  statusEl.textContent = `本批现有 ${currentBatch().items.length} 张样片`;
  reconcileRows();
  updateActions();
}

function toggleBag() {
  scroller.hidden = !scroller.hidden;
  if (scroller.hidden) {
    // 关闭附件袋:卸载全部行,不继续持有可读预览
    for (const [, row] of mounted) row.remove();
    mounted.clear();
    releaseAllUrls();
    statusEl.textContent = '附件袋已关闭';
  } else {
    // 重新打开:这批保留的图按当前数据重新生成预览
    reconcileRows();
    statusEl.textContent = `本批现有 ${currentBatch().items.length} 张样片`;
  }
}

addFilesInput.addEventListener('change', event => {
  addFiles(event.target.files);
  event.target.value = '';
});

document.querySelector('#sample').addEventListener('click', () => {
  const color = batchSelect.value === 'A' ? '#265d4c' : '#b36b33';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="75" height="45"><rect width="75" height="45" fill="${color}"/></svg>`;
  addFiles([new File([svg], '压痕.svg', { type: 'image/svg+xml' })]);
});

undoButton.addEventListener('click', undoRemove);
document.querySelector('#close').addEventListener('click', toggleBag);
batchSelect.addEventListener('change', switchBatch);

reconcileRows();
updateActions();

// 测试/自检钩子:只读指标,不改变任何生命周期行为
window.__bag = {
  liveUrlCount: () => liveUrls.size,
  liveUrlPeak: () => liveUrlPeak,
  createdCount: () => createCount,
  revokedCount: () => revokeCount,
  mountedCount: () => mounted.size,
  itemCount: () => currentBatch().items.length,
  hasPending: () => Boolean(currentBatch().pending),
  windowRange,
};
