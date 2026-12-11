const areaControl = document.querySelector('#area');
const entries = document.querySelector('#record');
const dataStates = new Map();
let active;
let stateToken = 0;
let panelToken = 0;
let currentArea = selected();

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
  const switched = currentArea !== area;
  currentArea = area;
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
  if (switched) {
    lookupToken++;
    document.querySelector('#findings').textContent = '';
    refreshHeart();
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
document.querySelector('#open').addEventListener('click', () => {
  if (!entries.hidden) update(areaControl.value, false);
  else update(areaControl.value, true);
});
document.querySelector('#download').addEventListener('click', async () => {
  const release = active;
  const kit = await report();
  if (release) kit.download(release);
});
addEventListener('popstate', () => { void present(); });

let lookupToken = 0;
const HEART_INTERVAL = 220;
const healthView = document.querySelector('#health');
const historyView = document.querySelector('#health-history');
const SAMPLE_LIMIT = 720;
const historyBars = [];
function ensureBars() {
  if (historyBars.length) return;
  const fragment = document.createDocumentFragment();
  for (let i = 0; i < SAMPLE_LIMIT; i++) {
    const bar = document.createElement('span');
    historyBars.push(bar);
    fragment.append(bar);
  }
  historyView.append(fragment);
}
let lastRendered = '';
function renderHealth(state) {
  ensureBars();
  healthView.textContent = state.label;
  const signature = state.area + '|' + state.samples.join(',');
  if (signature === lastRendered) return;
  lastRendered = signature;
  historyView.setAttribute('aria-label', state.label + '，最近720个样本');
  for (const [index, bar] of historyBars.entries()) {
    const reading = state.samples[index];
    bar.title = '样本 ' + (index + 1) + ' · ' + reading;
    bar.classList.toggle('alert', reading >= 75);
  }
}

let heartSeq = 0;
let heartController = null;
let heartTimer = 0;
function scheduleHeart(delay = HEART_INTERVAL) {
  clearTimeout(heartTimer);
  heartTimer = setTimeout(runHeart, delay);
}
async function runHeart() {
  clearTimeout(heartTimer);
  heartController?.abort();
  const seq = ++heartSeq;
  const area = currentArea;
  const controller = new AbortController();
  heartController = controller;
  try {
    const state = await read('/api/heart?area=' + area, controller.signal);
    if (seq === heartSeq && area === currentArea) renderHealth(state);
  } catch (error) {
    if (error.name !== 'AbortError') console.warn(error);
  } finally {
    if (seq === heartSeq && !document.hidden) scheduleHeart();
  }
}
function refreshHeart() {
  if (document.hidden) return;
  healthView.textContent = '交接值班';
  lastRendered = '';
  historyView.setAttribute('aria-label', '机房状态样本');
  void runHeart();
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    clearTimeout(heartTimer);
    heartController?.abort();
  } else {
    refreshHeart();
  }
});

const field = document.querySelector('#lookup');
field.addEventListener('input', async () => {
  const sent = field.value;
  const area = areaControl.value;
  const output = document.querySelector('#findings');
  const generation = ++lookupToken;
  if (!sent.trim()) { output.textContent = ''; return; }
  try {
    const result = await read('/api/search?' + new URLSearchParams({q:sent, area}));
    if (generation !== lookupToken || area !== areaControl.value || sent !== field.value) return;
    output.textContent = result.rows.length ? result.rows.map(row => row.note).join(' · ') : '没有匹配记录';
  } catch (error) {
    if (generation === lookupToken) output.textContent = error.message;
  }
});

void present();
refreshHeart();
