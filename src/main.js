const areaControl = document.querySelector('#area');
const entries = document.querySelector('#record');
const openButton = document.querySelector('#open');
const downloadButton = document.querySelector('#download');
const field = document.querySelector('#lookup');
const findings = document.querySelector('#findings');

// 每个测站的交接批次只拉取一次；面板失败后恢复明细时复用已显示的批次。
const batchCache = new Map();
let activeRelease;
let viewToken = 0;
let panelToken = 0;

function here() {
  return new URL(location.href);
}
function selected(url = here()) {
  const area = url.searchParams.get('area');
  return [...areaControl.options].some(option => option.value === area) ? area : 'central';
}
async function read(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('暂时无法读取记录');
  return res.json();
}
const summaryFor = area => read('/api/records?area=' + area);
function batchOf(area) {
  if (!batchCache.has(area)) {
    const pending = summaryFor(area);
    pending.catch(() => batchCache.delete(area));
    batchCache.set(area, pending);
  }
  return batchCache.get(area);
}
const detailsKit = () => import('./details.js');
const reportKit = () => import('./csv.js');

function entriesUrl(area) {
  const search = new URLSearchParams({ area });
  const trial = here().searchParams.get('trial');
  if (trial) search.set('trial', trial);
  return '/api/entries?' + search;
}

function showLoading() {
  entries.hidden = false;
  entries.replaceChildren();
  const tip = document.createElement('div');
  tip.className = 'panel-tip';
  tip.textContent = '读取中';
  entries.append(tip);
}

function showFailure(area, message) {
  entries.hidden = false;
  entries.replaceChildren();
  const box = document.createElement('div');
  box.className = 'panel-error';
  const text = document.createElement('p');
  text.className = 'panel-error-text';
  text.textContent = message;
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'panel-retry';
  retry.textContent = '重试';
  retry.addEventListener('click', () => { void loadEntries(area); });
  box.append(text, retry);
  entries.append(box);
  retry.focus();
}

async function loadEntries(area) {
  const generation = ++panelToken;
  showLoading();
  // 详情脚本只在真正打开测站详情时按需传输；聚焦或划过入口不触发加载。
  const kitPromise = detailsKit();
  try {
    const [release, response, kit] = await Promise.all([
      batchOf(area),
      read(entriesUrl(area)),
      kitPromise,
    ]);
    if (generation !== panelToken || area !== selected()) return;
    kit.renderEntries(entries, release, response.rows);
  } catch (error) {
    if (generation !== panelToken || area !== selected()) return;
    showFailure(area, error?.message || '暂时无法读取记录');
  }
}

async function present() {
  const url = here();
  const area = selected(url);
  const generation = ++viewToken;
  areaControl.value = area;
  downloadButton.disabled = true;
  const panelOpen = url.searchParams.get('view') === 'records';
  openButton.setAttribute('aria-expanded', String(panelOpen));
  openButton.setAttribute('aria-controls', 'record');
  if (panelOpen) {
    void loadEntries(area);
  } else {
    ++panelToken;
    entries.hidden = true;
    entries.replaceChildren();
  }
  try {
    const release = await batchOf(area);
    if (generation !== viewToken) return;
    activeRelease = release;
    document.querySelector('#area-name').textContent = release.name;
    document.querySelector('#summary').textContent = release.id + ' · ' + release.status;
    downloadButton.disabled = false;
  } catch {
    if (generation === viewToken) downloadButton.disabled = true;
  }
}

function update(area, panelOpen) {
  const url = here();
  url.searchParams.set('area', area);
  if (panelOpen) url.searchParams.set('view', 'records');
  else url.searchParams.delete('view');
  history.pushState(null, '', url);
  void present();
}

areaControl.addEventListener('change', () => {
  update(areaControl.value, !entries.hidden);
});
openButton.addEventListener('click', () => {
  if (entries.hidden) update(areaControl.value, true);
  else update(areaControl.value, false);
});
downloadButton.addEventListener('click', async () => {
  const release = activeRelease;
  const kit = await reportKit();
  if (release) kit.download(release);
});
addEventListener('popstate', () => { void present(); });
void present();
field.addEventListener('input', async () => {
  const sent = field.value;
  const area = areaControl.value;
  const output = findings;
  if (!sent.trim()) { output.textContent = ''; return; }
  const result = await read('/api/search?' + new URLSearchParams({ q: sent, area }));
  if (sent !== field.value || area !== areaControl.value) return;
  output.textContent = result.rows.length ? result.rows.map(row => row.note).join(' · ') : '没有匹配记录';
});
