const areaControl = document.querySelector('#area');
const entries = document.querySelector('#record');
const openButton = document.querySelector('#open');

// 每个入口（分区）各自维护概览批次与明细面板状态，单区临时失败不影响其它分区。
const summaries = new Map();
const panels = new Map();
let active;
let stateToken = 0;

// 生产版补读预算：在此期间给出当前明细或明确失败状态。
const RETRY_BUDGET = 850;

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
// 带整体时限的读取：超时按临时失败处理，保证补读在预算内给出明细或明确失败状态。
async function readWithin(url, deadline) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, deadline - performance.now()));
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error('暂时无法读取记录');
    return await res.json();
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('补读超时，请稍后重试');
    // 网络层失败（断连、拦截等）没有可读消息，统一成明确的失败状态文案。
    if (!error.message || error.message === 'Failed to fetch') throw new Error('暂时无法读取记录');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
const summaryFor = area => read('/api/records?area=' + area);
const details = () => import('./details.js');
const report = () => import('./csv.js');

function panelState(area) {
  let state = panels.get(area);
  if (!state) {
    // phase: idle → loading → ready / failed；ready/failed 下开合面板都不再发请求。
    state = { area, phase: 'idle', token: 0, rows: null, release: null, error: null };
    panels.set(area, state);
  }
  return state;
}
// 概览批次按入口缓存：切区、面板开合与补读都复用同一份，不重复取已看到的批次。
function summaryPromise(area) {
  let current = summaries.get(area);
  if (!current) {
    current = summaryFor(area).catch(error => {
      if (summaries.get(area) === current) summaries.delete(area);
      throw error;
    });
    summaries.set(area, current);
  }
  return current;
}
function entriesUrl(area) {
  const search = new URLSearchParams({ area });
  const trial = here().searchParams.get('trial');
  if (trial) search.set('trial', trial);
  return '/api/entries?' + search;
}

function headingFor(release) {
  const heading = document.createElement('h2');
  heading.textContent = release.name + ' · ' + release.id;
  return heading;
}
function renderLoading(state) {
  const nodes = [];
  if (state.release) nodes.push(headingFor(state.release));
  const note = document.createElement('div');
  note.className = 'status-line';
  note.textContent = '读取中';
  nodes.push(note);
  entries.replaceChildren(...nodes);
}
function renderFailed(state) {
  const nodes = [];
  if (state.release) nodes.push(headingFor(state.release));
  const note = document.createElement('div');
  note.className = 'status-line';
  note.textContent = state.error;
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'retry';
  retry.textContent = '重试';
  retry.addEventListener('click', () => { void loadEntries(selected(), { automatic: false }); });
  nodes.push(note, retry);
  entries.replaceChildren(...nodes);
}

// 补读只针对失败的明细请求本身；已拿到的批次号、位置与条目状态原样保留。
async function loadEntries(area, { automatic = true } = {}) {
  const state = panelState(area);
  if (state.phase === 'loading' || state.phase === 'ready') return;
  const generation = ++state.token;
  state.phase = 'loading';
  state.error = null;
  if (area === selected() && !entries.hidden) renderLoading(state);

  const deadline = performance.now() + RETRY_BUDGET;
  const releasePromise = state.release ? Promise.resolve(state.release) : summaryPromise(area);
  try {
    // 临时失败后自动补读一次；仍然失败则保留明确失败状态，交给手动重试。
    let response;
    try {
      response = await readWithin(entriesUrl(area), deadline);
    } catch (error) {
      if (!automatic) throw error;
      response = await readWithin(entriesUrl(area), deadline);
    }
    const release = await releasePromise;
    const kit = await details();
    if (generation !== state.token || area !== selected()) return;
    state.release = release;
    state.rows = response.rows;
    state.phase = 'ready';
    // 面板可能在请求期间被收起过；仍处于同区且重新展开时才落地渲染。
    if (!entries.hidden) kit.renderEntries(entries, release, response.rows);
  } catch (error) {
    if (generation !== state.token || area !== selected()) return;
    state.phase = 'failed';
    state.error = error.message;
    if (!entries.hidden) renderFailed(state);
  }
}

async function showPanel(area) {
  const state = panelState(area);
  entries.hidden = false;
  if (state.phase === 'ready') {
    const kit = await details();
    if (area === selected() && !entries.hidden && state.phase === 'ready') {
      kit.renderEntries(entries, state.release, state.rows);
    }
    return;
  }
  if (state.phase === 'failed') {
    renderFailed(state);
    return;
  }
  // loading（例如收起后重新展开）：立即占位，结果由在途请求落地。
  if (state.phase === 'loading') {
    renderLoading(state);
    return;
  }
  await loadEntries(area);
}

async function present() {
  const url = here();
  const area = selected(url);
  const generation = ++stateToken;
  areaControl.value = area;
  document.querySelector('#download').disabled = true;
  const current = summaryPromise(area);
  if (url.searchParams.get('view') === 'records') void showPanel(area);
  else {
    entries.hidden = true;
    panelState(area).token++;
  }
  const release = await current;
  if (generation !== stateToken) return;
  active = release;
  document.querySelector('#area-name').textContent = release.name;
  document.querySelector('#summary').textContent = release.id + ' · ' + release.status;
  document.querySelector('#download').disabled = false;
  panelState(area).release = release;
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
