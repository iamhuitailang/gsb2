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
async function read(url, signal) {
  const res = await fetch(url, signal ? { signal } : undefined);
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
void read('/api/board-message').then(({message}) => { document.querySelector('#bulletin').textContent = message; });
const field = document.querySelector('#lookup');
const findings = document.querySelector('#findings');
const SEARCH_DEBOUNCE_MS = 300;
let searchTimer;
let searchController;
let searchSeq = 0;

function renderFindings(rows) {
  findings.textContent = rows.length ? rows.map(row => row.note).join(' · ') : '没有匹配记录';
}

// One debounced, scoped, abortable lookup per burst of typing instead of a
// request on every keystroke. Stale in-flight requests are cancelled so a
// slow response can never overwrite newer input or another area's results.
function scheduleSearch() {
  const seq = ++searchSeq;
  if (searchController) searchController.abort();
  if (searchTimer) clearTimeout(searchTimer);
  const query = field.value;
  const area = areaControl.value;
  if (!query.trim()) {
    findings.textContent = '';
    return;
  }
  searchTimer = setTimeout(async () => {
    const controller = new AbortController();
    searchController = controller;
    try {
      const result = await read('/api/search?' + new URLSearchParams({ q: query, area }), controller.signal);
      // Guard against responses landing after newer input or an area switch.
      if (seq !== searchSeq || query !== field.value || area !== areaControl.value) return;
      renderFindings(result.rows);
    } catch (error) {
      if (error.name === 'AbortError') return;
      if (seq === searchSeq) findings.textContent = error.message;
    }
  }, SEARCH_DEBOUNCE_MS);
}

field.addEventListener('input', scheduleSearch);
// Re-scope an in-progress lookup immediately when the area changes; the old
// area's result is dropped and the same query re-runs against the new rack.
areaControl.addEventListener('change', () => {
  if (searchController) searchController.abort();
  if (searchTimer) clearTimeout(searchTimer);
  findings.textContent = '';
  scheduleSearch();
});
