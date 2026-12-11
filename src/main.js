const areaControl = document.querySelector('#area');
const entries = document.querySelector('#record');
const openButton = document.querySelector('#open');
const dataStates = new Map();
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
const summaryFor = area => read('/api/records?area=' + area);
const details = () => importWithRecovery(() => import('./details.js'));
const report = () => import('./csv.js');
const MAX_ATTEMPTS = 2;

// ---- 专用配色样式：仅明细面板按需加载，失败后随网络恢复重试，在线会话最多 2 次请求 ----
const THEME_HREF = '/entry-guide.css';
let themePromise;
let recoveryWaiters;

function notifyRecovery() {
  const waiters = recoveryWaiters;
  recoveryWaiters = null;
  if (waiters) for (const resolve of waiters) resolve();
}

function waitForRecovery() {
  if (navigator.onLine) return Promise.resolve();
  if (!recoveryWaiters) {
    recoveryWaiters = new Set();
    addEventListener('online', notifyRecovery, { once: true });
  }
  return new Promise(resolve => recoveryWaiters.add(resolve));
}

// 离线失败的请求不会到达服务器，不消耗尝试额度；只有在线发起的尝试才计入 MAX_ATTEMPTS。
async function retryWithRecovery(task) {
  let onlineAttempts = 0;
  for (;;) {
    const wasOnline = navigator.onLine;
    if (wasOnline) onlineAttempts++;
    try {
      return await task();
    } catch (error) {
      if (wasOnline && onlineAttempts >= MAX_ATTEMPTS) throw error;
      await waitForRecovery();
    }
  }
}

// 动态 import 失败会被浏览器缓存为 rejected，网络恢复后需要重新调用 import()。
function importWithRecovery(load) {
  return retryWithRecovery(load);
}

function loadThemeOnce() {
  return new Promise(resolve => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = THEME_HREF;
    let settled = false;
    link.addEventListener('load', () => {
      if (!settled) { settled = true; resolve(true); }
    });
    link.addEventListener('error', () => {
      link.remove();
      if (!settled) { settled = true; resolve(false); }
    });
    document.head.append(link);
  });
}

function loadTheme() {
  if (!themePromise) {
    themePromise = retryWithRecovery(async () => {
      const ok = await loadThemeOnce();
      if (!ok) throw new Error('配色样式暂时不可用');
      return true;
    }).catch(() => false);
  }
  return themePromise;
}

function readWithRecovery(request, isCurrent) {
  return retryWithRecovery(request).catch(error => {
    if (!isCurrent()) return new Promise(() => {});
    throw error;
  });
}

async function showEntries(area) {
  const generation = ++panelToken;
  entries.hidden = false;
  entries.textContent = '读取中';
  const search = new URLSearchParams({area});
  const trial = here().searchParams.get('trial');
  if (trial) search.set('trial', trial);
  const base = dataStates.get(area) ?? summaryFor(area);
  const request = () => read('/api/entries?' + search);
  void loadTheme();
  try {
    const [release, response] = await Promise.all([
      base,
      readWithRecovery(request, () => generation === panelToken && area === selected()),
    ]);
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
  dataStates.set(area, current);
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
