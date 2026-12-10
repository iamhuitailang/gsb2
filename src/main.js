const areaControl = document.querySelector('#area');
const entries = document.querySelector('#record');
const openButton = document.querySelector('#open');
const dataStates = new Map();
let active;
let stateToken = 0;
let panelToken = 0;
let healthToken = 0;
let healthInFlight = false;
let healthAbort = null;

function here() {
  return new URL(location.href);
}
function selected(url = here()) {
  const area = url.searchParams.get('area');
  return [...areaControl.options].some(option => option.value === area) ? area : 'central';
}
async function read(url, signal) {
  const res = await fetch(url, signal ? {signal} : undefined);
  if (!res.ok) throw new Error('暂时无法读取记录');
  return res.json();
}
const summaryFor = area => read('/api/records?area=' + area);
const details = () => import('./details.js');
const report = () => import('./csv.js');

async function showEntries(area) {
  const generation = ++panelToken;
  entries.hidden = false;
  entries.textContent = '读取中';
  const search = new URLSearchParams({area});
  const trial = here().searchParams.get('trial');
  if (trial) search.set('trial', trial);
  const base = dataStates.get(area) ?? summaryFor(area);
  // 船期明细与泊位状态互不依赖, 并行发起避免等状态返回后才请求明细的瀑布
  const entryResponse = read('/api/entries?' + search);
  const kitReady = details();
  try {
    const [release, response, kit] = await Promise.all([base, entryResponse, kitReady]);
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
  if (generation !== stateToken || area !== selected()) return;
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

// 状态检查: 标签后台时不新增请求; 在途最多一个; 响应按区域和代次守卫, 迟到结果不会覆盖当前泊位
async function checkHealth() {
  if (document.hidden || healthInFlight) return;
  healthInFlight = true;
  const generation = ++healthToken;
  const area = areaControl.value;
  healthAbort = new AbortController();
  try {
    const state = await read('/api/heart?area=' + area, healthAbort.signal);
    if (generation === healthToken && area === areaControl.value) {
      document.querySelector('#health').textContent = state.label;
    }
  } catch {
    // 中止或单次检查失败都保留原状态, 等下一轮
  } finally {
    healthInFlight = false;
    healthAbort = null;
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    // 标签进入后台: 中止在途检查, 后台期间不再产生状态请求
    healthAbort?.abort();
  } else {
    void checkHealth();
  }
});
void checkHealth();
setInterval(() => { void checkHealth(); }, 220);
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
