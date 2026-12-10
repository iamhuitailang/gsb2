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

const entryRequests = new Map();
function entriesFor(area) {
  const trial = here().searchParams.get('trial');
  const key = area + '\u0000' + (trial ?? '');
  let request = entryRequests.get(key);
  if (!request) {
    const search = new URLSearchParams({area});
    if (trial) search.set('trial', trial);
    request = read('/api/entries?' + search);
    entryRequests.set(key, request);
    const settle = () => {
      if (entryRequests.get(key) === request) entryRequests.delete(key);
    };
    request.then(settle, settle);
  }
  return request;
}

async function showEntries(area) {
  const generation = ++panelToken;
  entries.hidden = false;
  entries.textContent = '读取中';
  const base = dataStates.get(area) ?? summaryFor(area);
  try {
    const [release, response] = await Promise.all([base, entriesFor(area)]);
    const kit = await details();
    if (generation !== panelToken || entries.hidden || selected() !== area) return;
    kit.renderEntries(entries, release, response.rows);
  } catch (error) {
    if (generation === panelToken && !entries.hidden) entries.textContent = error.message;
  }
}

let shownArea;
async function present() {
  const url = here();
  const area = selected(url);
  const generation = ++stateToken;
  if (area !== shownArea) {
    shownArea = area;
    active = undefined;
    const label = [...areaControl.options].find(option => option.value === area)?.textContent ?? '';
    document.querySelector('#area-name').textContent = label;
    document.querySelector('#summary').textContent = '正在载入';
  }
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
  if (generation !== stateToken || selected() !== area) return;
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
