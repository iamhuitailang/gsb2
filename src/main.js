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

let guideStyle;
function mountGuideStyle() {
  guideStyle ??= Object.assign(document.createElement('link'), {rel: 'stylesheet', href: '/entry-guide.css'});
  if (!guideStyle.isConnected) document.head.append(guideStyle);
}
function unmountGuideStyle() {
  guideStyle?.remove();
}

async function showEntries(area) {
  const generation = ++panelToken;
  mountGuideStyle();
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
  if (area !== lastArea) {
    lastArea = area;
    refreshSearch();
  }
  document.querySelector('#download').disabled = true;
  const current = summaryFor(area);
  dataStates.set(area, current);
  if (url.searchParams.get('view') === 'records') void showEntries(area);
  else {
    ++panelToken;
    entries.hidden = true;
    unmountGuideStyle();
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
const field = document.querySelector('#lookup');
const output = document.querySelector('#findings');
let searchTimer;
let searchSeq = 0;
let lastArea;

async function runSearch() {
  const seq = ++searchSeq;
  const sent = field.value;
  const area = areaControl.value;
  if (!sent.trim()) { output.textContent = ''; return; }
  try {
    const result = await read('/api/search?' + new URLSearchParams({q: sent, area}));
    if (seq !== searchSeq || sent !== field.value || area !== areaControl.value) return;
    output.textContent = result.rows.length ? result.rows.map(row => row.note).join(' · ') : '没有匹配记录';
  } catch (error) {
    if (seq === searchSeq) output.textContent = error.message;
  }
}

function refreshSearch() {
  ++searchSeq;
  clearTimeout(searchTimer);
  if (!field.value.trim()) { output.textContent = ''; return; }
  searchTimer = setTimeout(runSearch, 300);
}

field.addEventListener('input', refreshSearch);
void present();
