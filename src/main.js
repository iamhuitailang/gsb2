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
let heartBusy = false;
let heartRefreshDue = false;
let heartTimer;
async function checkHealth() {
  const area = areaControl.value;
  try {
    const state = await read('/api/heart?area=' + area);
    if (area === areaControl.value) document.querySelector('#health').textContent = state.label;
  } catch {
    // 单次状态检查失败不改写当前状态, 等下一轮
  }
}
function scheduleHeart(delay) {
  clearTimeout(heartTimer);
  heartTimer = setTimeout(heartTick, delay);
}
async function heartTick() {
  if (document.hidden || heartBusy) return; // 后台不发新请求; 同一时刻只允许一个检查在途
  heartBusy = true;
  try {
    await checkHealth();
  } finally {
    heartBusy = false;
  }
  if (document.hidden) return; // 进入后台则停止续轮询, 等 visibilitychange 唤醒
  scheduleHeart(heartRefreshDue ? 0 : 220);
  heartRefreshDue = false;
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (heartBusy) heartRefreshDue = true; // 在途请求落地后立即补一次, 不并飞
  scheduleHeart(0); // 回到前台立即检查, 不等下一个轮询周期
});
scheduleHeart(0);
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
