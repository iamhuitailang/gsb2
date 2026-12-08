const areaControl = document.querySelector('#area');
const entries = document.querySelector('#record');
const openButton = document.querySelector('#open');
let active;
let stateToken = 0;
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
const details = () => import('./details.js');
const report = () => import('./csv.js');

// 同一档案室的概览查询复用在途请求，避免一轮状态里发出两份首轮查询
const summaryPending = new Map();
function summaryFor(area) {
  const pending = summaryPending.get(area);
  if (pending) return pending;
  const request = read('/api/records?area=' + area);
  summaryPending.set(area, request);
  request.finally(() => summaryPending.delete(area));
  return request;
}

async function showEntries(area) {
  const generation = ++panelToken;
  entries.hidden = false;
  entries.textContent = '读取中';
  const search = new URLSearchParams({area});
  const trial = here().searchParams.get('trial');
  if (trial) search.set('trial', trial);
  const base = summaryFor(area);
  const request = () => read('/api/entries?' + search);
  try {
  const [release, response] = await Promise.all([base, request()]);
    const kit = await details();
    if (generation !== panelToken || area !== selected()) return;
    kit.renderEntries(entries, release, response.rows);
  } catch (error) {
    if (generation === panelToken) entries.textContent = error.message;
  }
}

async function present() {
  const url = here();
  const area = selected(url);
  const generation = ++stateToken;
  areaControl.value = area;
  document.querySelector('#download').disabled = true;
  const current = summaryFor(area);
  if (url.searchParams.get('view') === 'records') void showEntries(area);
  else {
    ++panelToken;
    entries.hidden = true;
  }
  const release = await current;
  if (generation !== stateToken) return;
  active = release;
  document.querySelector('#area-name').textContent = release.name;
  document.querySelector('#summary').textContent = release.id + ' · ' + release.status;
  document.querySelector('#download').disabled = false;
}

function update(area, panelOpen) {
  const url = here();
  url.searchParams.set('area', area);
  if (panelOpen) url.searchParams.set('view', 'records');
  else url.searchParams.delete('view');
  history.pushState(null, '', url);
  void present();
}

areaControl.addEventListener('change', () => update(areaControl.value, !entries.hidden));
openButton.addEventListener('click', () => {
  if (!entries.hidden) update(areaControl.value, false);
  else update(areaControl.value, true);
});
document.querySelector('#download').addEventListener('click', async () => {
  const release = active;
  const kit = await report();
  if (release) kit.download(release);
});
addEventListener('popstate', () => { void present(); });
void present();

// 状态检查：页面可见时才轮询；上一轮请求结束后再排下一轮，保证同一时刻只有一个在途请求；
// 切回前台立即补一次检查。
const HEALTH_INTERVAL = 220;
let healthTimer = 0;
let healthInFlight = false;
let healthScheduled = false;
function scheduleHealth() {
  if (healthScheduled || document.visibilityState !== 'visible') return;
  healthScheduled = true;
  healthTimer = setTimeout(runHealth, HEALTH_INTERVAL);
}
async function runHealth() {
  clearTimeout(healthTimer);
  healthScheduled = false;
  if (healthInFlight || document.visibilityState !== 'visible') return;
  healthInFlight = true;
  try {
    const state = await read('/api/heart?area=' + areaControl.value);
    document.querySelector('#health').textContent = state.label;
  } catch {
    // 单次状态检查失败不影响下一轮
  } finally {
    healthInFlight = false;
    scheduleHealth();
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void runHealth();
  else {
    clearTimeout(healthTimer);
    healthScheduled = false;
  }
});
void runHealth();

const field = document.querySelector('#lookup');
field.addEventListener('input', async () => {
  const sent = field.value;
  const area = areaControl.value;
  const output = document.querySelector('#findings');
  if (!sent.trim()) { output.textContent = ''; return; }
  const result = await read('/api/search?' + new URLSearchParams({q:sent, area}));
  if (sent !== field.value || area !== areaControl.value) return;
  output.textContent = result.rows.length ? result.rows.map(row => row.note).join(' · ') : '没有匹配记录';
});
