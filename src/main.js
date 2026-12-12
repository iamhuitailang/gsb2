const areaControl = document.querySelector('#area');
const entries = document.querySelector('#record');
const openButton = document.querySelector('#open');
const overviewInFlight = new Map();
const overviewStates = new Map();
const listStates = new Map();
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
  const res = await fetch(url, {cache: 'no-store'});
  if (!res.ok) throw new Error('暂时无法读取记录');
  return res.json();
}
const revisionOf = payload => payload?.revision ?? payload?.rev ?? null;
const details = () => import('./details.js');
const report = () => import('./csv.js');

// 概览也带已验证修订做条件请求：同修订回 304 并复用已验证概览，
// 服务修订已变则取回新概览。一次直达同段只会真正请求一次。
function summaryFor(area) {
  const pending = overviewInFlight.get(area);
  if (pending) return pending;
  const cached = overviewStates.get(area);
  const revision = revisionOf(cached);
  const request = (async () => {
    const search = new URLSearchParams({area});
    if (revision) search.set('rev', revision);
    const res = await fetch('/api/records?' + search, {
      cache: 'no-store',
      ...(revision && {headers: {'If-None-Match': '"' + revision + '"'}}),
    });
    if (res.status === 304) {
      if (!cached) throw new Error('暂时无法读取记录');
      return cached;
    }
    if (!res.ok) throw new Error('暂时无法读取记录');
    return res.json();
  })();
  const tracked = request.finally(() => {
    if (overviewInFlight.get(area) === tracked) overviewInFlight.delete(area);
  });
  overviewInFlight.set(area, tracked);
  return tracked;
}

// 地址同时表明当前补给段与真实修订；只在段未被切走时回写，旧回包不得改写新段。
function showAddress(area, revision) {
  if (area !== selected()) return;
  const url = here();
  let changed = false;
  if (url.searchParams.get('area') !== area) {
    url.searchParams.set('area', area);
    changed = true;
  }
  if (revision && url.searchParams.get('rev') !== revision) {
    url.searchParams.set('rev', revision);
    changed = true;
  }
  if (changed) history.replaceState(history.state, '', url);
}

// 预览标注概览自身的段与修订；地址采用更靠前的真实修订（清单已渲染时取清单修订），
// 避免晚到的概览回包把地址或清单已确认的修订改回去。
function showOverview(area, release, revision = revisionOf(release)) {
  if (area !== selected()) return;
  const listRevision = !entries.hidden && entries.dataset.area === area ? entries.dataset.revision : null;
  const name = document.querySelector('#area-name');
  const summary = document.querySelector('#summary');
  name.textContent = release.name;
  name.dataset.area = area;
  summary.textContent = release.id + ' · ' + release.status + (revision ? ' · 修订 ' + revision : '');
  summary.dataset.area = area;
  for (const node of [name, summary]) {
    if (revision) {
      node.dataset.revision = revision;
      node.dataset.rev = revision;
    } else {
      delete node.dataset.revision;
      delete node.dataset.rev;
    }
  }
  showAddress(area, listRevision || revision);
}

function showFailure(error) {
  document.querySelector('#area-name').textContent = '暂时无法读取记录';
  const summary = document.querySelector('#summary');
  summary.textContent = error.message;
  delete summary.dataset.revision;
  // 读取失败时地址里不能留下无法验证的旧修订。
  const url = here();
  if (url.searchParams.has('rev')) {
    url.searchParams.delete('rev');
    history.replaceState(history.state, '', url);
  }
}

// 带上已验证修订作为条件请求：同修订由服务端回 304，客户端复用已验证清单，
// 不再回传整份业务正文；服务修订一旦变化，服务端会返回新修订与全文。
async function entriesFor(area, revision) {
  const search = new URLSearchParams({area});
  const trial = here().searchParams.get('trial');
  if (trial) search.set('trial', trial);
  if (revision) search.set('rev', revision);
  const res = await fetch('/api/entries?' + search, {
    cache: 'no-store',
    ...(revision && {headers: {'If-None-Match': '"' + revision + '"'}}),
  });
  if (res.status === 304) return {status: 304, revision};
  if (!res.ok) throw new Error('暂时无法读取记录');
  const data = await res.json();
  const header = res.headers.get('etag');
  const fromHeader = header ? header.replace(/^W\//, '').replaceAll('"', '').trim() : null;
  return {status: 200, revision: revisionOf(data) ?? fromHeader, rows: data.rows ?? []};
}

async function showEntries(area, overview) {
  const generation = ++panelToken;
  entries.hidden = false;
  entries.textContent = '读取中';
  entries.dataset.area = area;
  delete entries.dataset.revision;
  delete entries.dataset.rev;
  // 已有验证清单时，带其上修订做条件请求：同修订服务端回 304，
  // 直接复用已验证清单，网络不再传任何业务正文；服务修订已变则回全文。
  const validated = listStates.get(area);
  const requested = validated?.revision ?? null;
  // 明细专用代码只在打开明细时加载，并与数据请求同时起跑。
  const kitReady = details();
  // 明细请求立即起跑，与概览并发，起点几乎同时。
  const request = entriesFor(area, requested);
  try {
    const response = await request;
    if (generation !== panelToken || area !== selected()) return;
    let revision = response.revision;
    let rows;
    if (response.status === 304) {
      if (!validated) throw new Error('暂时无法读取记录');
      revision = validated.revision;
      rows = validated.rows;
    } else {
      rows = response.rows ?? [];
      if (revision) listStates.set(area, {revision, rows});
      else listStates.delete(area);
    }
    const release = await overview;
    if (generation !== panelToken || area !== selected()) return;
    const releaseRevision = revisionOf(release);
    // 概览看到新修订而清单还是旧的时候，必须取全文，
    // 绝不拿旧清单冒充新修订。
    if (releaseRevision && releaseRevision !== revision) {
      const fresh = await entriesFor(area);
      if (generation !== panelToken || area !== selected()) return;
      revision = fresh.revision ?? releaseRevision;
      rows = fresh.rows ?? [];
      if (revision) listStates.set(area, {revision, rows});
      else listStates.delete(area);
    }
    revision = revision ?? releaseRevision;
    const kit = await kitReady;
    if (generation !== panelToken || area !== selected()) return;
    // 渲染与回写地址前再次确认段与世代：旧回包不得改写新段。
    kit.renderEntries(entries, release, rows ?? [], revision);
    entries.dataset.area = area;
    if (revision) {
      entries.dataset.revision = revision;
      entries.dataset.rev = revision;
    } else {
      delete entries.dataset.revision;
      delete entries.dataset.rev;
    }
    // 清单已按该修订渲染，概览与地址都采用该修订。
    showOverview(area, release, revision);
  } catch (error) {
    if (generation === panelToken && area === selected()) {
      entries.dataset.area = area;
      entries.textContent = error.message;
    }
  }
}

async function present() {
  const url = here();
  const area = selected(url);
  const generation = ++stateToken;
  areaControl.value = area;
  document.querySelector('#download').disabled = true;
  const current = summaryFor(area);
  if (url.searchParams.get('view') === 'records') void showEntries(area, current);
  else {
    ++panelToken;
    entries.hidden = true;
    entries.removeAttribute('data-revision');
    entries.removeAttribute('data-rev');
  }
  try {
    const release = await current;
    if (generation !== stateToken || area !== selected()) return;
    active = release;
    overviewStates.set(area, release);
    showOverview(area, release);
    document.querySelector('#download').disabled = false;
  } catch (error) {
    if (generation !== stateToken || area !== selected()) return;
    showFailure(error);
  }
}

function update(area, panelOpen) {
  const url = here();
  url.searchParams.set('area', area);
  if (panelOpen) url.searchParams.set('view', 'records');
  else url.searchParams.delete('view');
  const known = revisionOf(overviewStates.get(area));
  if (known) url.searchParams.set('rev', known);
  else url.searchParams.delete('rev');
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
