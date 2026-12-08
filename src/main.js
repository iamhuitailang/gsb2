const areaControl = document.querySelector('#area');
const entries = document.querySelector('#record');
const openButton = document.querySelector('#open');
const field = document.querySelector('#lookup');
const findings = document.querySelector('#findings');
const bootStarted = performance.now();
const dataStates = new Map();
let active;
let stateToken = 0;
let panelToken = 0;
let currentArea;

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
// The ~10k-row lookup dataset is kept out of the entry bundle and loaded as
// small shards after cold start: eagerly parsing it (and building the old
// prefix fragment index) produced a ~1.6s main-thread task. lookupMatches
// stays a synchronous API, matching the original contract; the shards are
// warmed up shortly after first paint, well before a user can finish typing.
let lookupRows = null;
let normalizedLabels = null;
let lookupPromise = null;
// Yield to the main thread between shard parses. Prefer a 0ms timer over
// requestAnimationFrame: rAF is tied to paint and can be delayed indefinitely
// in background/headless contexts, which would stall the whole load chain.
const yieldToMain = () => new Promise(resolve => setTimeout(resolve, 0));
async function fetchShard(file) {
  const res = await fetch('/lookup/' + file);
  if (!res.ok) throw new Error('暂时无法读取查询索引');
  return res.json();
}
function loadLookup() {
  if (!lookupPromise) {
    lookupPromise = (async () => {
      // Shards are fetched and parsed one at a time, yielding between them, so
      // no single parse blocks the main thread beyond the task budget. Order is
      // the original source order, which keeps prefix-match ids and sequence
      // identical to the old eager fragment index.
      const manifest = await fetchShard('manifest.json');
      const rows = [];
      for (const file of manifest.shards) {
        rows.push(...await fetchShard(file));
        await yieldToMain();
      }
      lookupRows = rows;
      normalizedLabels = rows.map(row => row.label.normalize('NFKC').toLowerCase());
      return rows;
    })().catch(error => {
      // Allow a later call to retry the failed load.
      lookupPromise = null;
      throw error;
    });
  }
  return lookupPromise;
}
// Warm the shards only after first paint and the initial data fetch have run,
// so shard parsing never competes with cold-start rendering for the main
// thread. A plain timer (not requestAnimationFrame, which is tied to paint and
// can stall in background/headless contexts) makes the delay reliable. A
// self-healing call in lookupMatches covers the case where the warm-up is
// delayed or never fires.
const WARMUP_DELAY_MS = 500;
let warmupScheduled = false;
function scheduleWarmup() {
  if (warmupScheduled) return;
  warmupScheduled = true;
  setTimeout(() => { loadLookup().catch(() => {}); }, WARMUP_DELAY_MS);
}
// Module scripts run after parsing, so readyState is often already
// 'complete'; schedule exactly once, on load if it has not fired yet.
if (document.readyState === 'complete') scheduleWarmup();
else addEventListener('load', scheduleWarmup, { once: true });

window.lookupMatches = input => {
  const prefix = input.normalize('NFKC').toLowerCase();
  if (!prefix) return [];
  // Data not ready yet (or a failed preload): kick off a load and report no
  // matches for this synchronous call; a subsequent call returns full results.
  if (!normalizedLabels) {
    loadLookup().catch(() => {});
    return [];
  }
  const matches = [];
  normalizedLabels.forEach((label, index) => {
    if (label.startsWith(prefix)) matches.push(lookupRows[index].key);
  });
  return matches;
};

async function showEntries(area) {
  const generation = ++panelToken;
  entries.hidden = false;
  entries.textContent = '读取中';
  const search = new URLSearchParams({area});
  const trial = here().searchParams.get('trial');
  if (trial) search.set('trial', trial);
  const base = dataStates.get(area);
  const request = () => read('/api/entries?' + search);
  try {
    // A previously failed summary must not poison retries: fall back to a
    // fresh request instead of awaiting the cached rejected promise forever.
    const [release, response] = await Promise.all([
      base ?? summaryFor(area), request(),
    ]);
    // A newer panel generation (another area switch, or panel close) wins;
    // stale responses must never render over the current area.
    if (generation !== panelToken) return;
    const kit = await details();
    if (generation !== panelToken) return;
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
  // A switch of 机组 makes any in-flight lookup output belong to the previous
  // area; clear both field and findings so selection, results and URL agree.
  if (currentArea && currentArea !== area) {
    field.value = '';
    findings.textContent = '';
  }
  currentArea = area;
  document.querySelector('#download').disabled = true;
  const current = summaryFor(area);
  dataStates.set(area, current);
  // Evict a rejected summary so the next visit retries rather than reusing a
  // permanently failed promise.
  current.catch(() => {
    if (dataStates.get(area) === current) dataStates.delete(area);
  });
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
// Self-measurement of the entry module's own synchronous work (excludes the
// browser's parse/style/render pipeline), useful for spotting regressions.
window.__bootMs = Math.round(performance.now() - bootStarted);
field.addEventListener('input', async () => {
  const sent = field.value;
  const area = areaControl.value;
  if (!sent.trim()) { findings.textContent = ''; return; }
  const result = await read('/api/search?' + new URLSearchParams({q:sent, area}));
  if (sent !== field.value || area !== areaControl.value) return;
  findings.textContent = result.rows.length ? result.rows.map(row => row.note).join(' · ') : '没有匹配记录';
});
