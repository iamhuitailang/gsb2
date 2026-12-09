const STATE_KEY = 'verified-records';
const READ_CACHE_PREFIX = 'read-cache:';
const STATE_LOCK = 'verified-records-state';
const READ_LOCK_PREFIX = 'verified-records-read:';
const CHANNEL_NAME = 'verified-records-sync';
const TAB_ID = Math.random().toString(36).slice(2);

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Run a read-modify-write exclusively across every tab in this browser. */
async function withLock(name, task) {
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    return navigator.locks.request(name, task);
  }
  // Fallback for browsers without Web Locks: a localStorage mutex shared by tabs.
  const key = 'lock:' + name;
  const owner = TAB_ID + ':' + Math.random().toString(36).slice(2);
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (localStorage.getItem(key) === null) {
      localStorage.setItem(key, owner);
      if (localStorage.getItem(key) === owner) {
        try { return await task(); }
        finally { if (localStorage.getItem(key) === owner) localStorage.removeItem(key); }
      }
    }
    await sleep(20 + Math.random() * 40);
  }
  return task();
}

function normalize(item) {
  const field = item.field ?? item.group ?? '';
  return {
    field,
    group: item.group ?? field,
    value: item.value,
    revision: Number(item.revision) || 0,
  };
}

/** A total order identical in every tab, so conflicts resolve the same way. */
function order(entries) {
  return [...entries].sort((a, b) =>
    a.revision - b.revision ||
    String(a.field).localeCompare(String(b.field)) ||
    String(a.value).localeCompare(String(b.value)));
}

/**
 * The confirmation log keeps every valid reading. This per-field view picks
 * the definite current reading: the highest revision wins, so a same-field
 * conflict resolves identically on both screens. Revisions are assigned while
 * holding the shared lock, so at most one wins.
 */
function resolve(entries) {
  const fields = new Map();
  for (const item of order(entries)) fields.set(item.field, item);
  return [...fields.values()];
}

function loadState() {
  let parsed = null;
  try { parsed = JSON.parse(localStorage.getItem(STATE_KEY) ?? 'null'); } catch { parsed = null; }
  if (!parsed || typeof parsed !== 'object') return { revision: 0, entries: [] };
  const entries = order(Array.isArray(parsed.entries) ? parsed.entries.map(normalize) : []);
  const highest = entries.reduce((max, item) => Math.max(max, item.revision), Number(parsed.revision) || 0);
  return { revision: highest, entries };
}

function readCache(cacheKey) {
  try { return JSON.parse(localStorage.getItem(cacheKey) ?? 'null'); }
  catch { return null; }
}

export function fixture({ config, stage, query, button, report }) {
  const channel = typeof BroadcastChannel === 'undefined'
    ? null
    : new BroadcastChannel(CHANNEL_NAME);
  const announce = message => channel?.postMessage({ ...message, from: TAB_ID });

  const initial = loadState();
  let entries = initial.entries;
  let revision = initial.revision;
  let group = 'A';
  let current = null;
  let reads = 0;
  let lastState = JSON.stringify({ revision, entries });

  function show() {
    const list = document.createElement('ul');
    for (const item of entries) {
      const li = document.createElement('li');
      li.dataset.field = item.field;
      li.dataset.revision = String(item.revision);
      li.textContent = item.group + ' · ' + item.value + ' · r' + item.revision;
      list.append(li);
    }
    const settled = resolve(entries);
    // The definite current reading per field, shown next to the full log so a
    // same-field conflict has one visible, stable result.
    let note = null;
    if (settled.length) {
      note = document.createElement('p');
      note.id = 'resolved';
      note.textContent = '当前有效：' + settled.map(item => item.group + ' ' + item.value).join(' / ');
    }
    stage.replaceChildren(...[list, note].filter(Boolean));
    report(group + '组 · 已确认 ' + entries.length + ' 条', {
      group, revision,
      entries: entries.map(item => item.value).join('|'),
      resolved: settled.map(item => item.field + ':' + item.value).join('|'),
      reads, shown: current?.key ?? '', shownRevision: current?.revision ?? 0,
    });
  }

  /** Adopt shared state if (and only if) another tab has advanced it. */
  function syncState() {
    const state = loadState();
    const snapshot = JSON.stringify({ revision: state.revision, entries: state.entries });
    if (snapshot === lastState) return;
    revision = state.revision;
    entries = state.entries;
    lastState = snapshot;
    show();
  }

  // A confirmation is a read-modify-write on the shared log, serialised across
  // tabs so neither tab's valid reading replaces the other's. The revision is
  // assigned inside the lock, giving same-field conflicts a definite winner.
  async function confirm() {
    const value = query.value;
    const field = group;
    await withLock(STATE_LOCK, () => {
      const state = loadState();
      const nextRevision = Math.max(state.revision, revision, ...state.entries.map(item => item.revision)) + 1;
      const nextEntries = order([...state.entries, { field, group, value, revision: nextRevision }]);
      const next = { revision: nextRevision, entries: nextEntries };
      localStorage.setItem(STATE_KEY, JSON.stringify(next));
      revision = next.revision;
      entries = next.entries;
      lastState = JSON.stringify({ revision, entries });
      announce({ type: 'state', revision });
    });
    show();
  }

  /**
   * Fetch complete records for a group and revision. The first tab in this
   * browser to ask does the network read; every other tab (and later ask)
   * reuses the cached copy, so the same revision transfers at most once.
   */
  async function fetchRead(key, rev) {
    const cacheKey = READ_CACHE_PREFIX + key + ':' + rev;
    const cached = readCache(cacheKey);
    if (cached) return cached;
    return withLock(READ_LOCK_PREFIX + cacheKey, async () => {
      const raced = readCache(cacheKey); // another tab may have filled it while we waited
      if (raced) return raced;
      reads++;
      const response = await fetch('/api/read?key=' + encodeURIComponent(key) + '&rev=' + encodeURIComponent(rev));
      if (!response.ok) throw new Error('read ' + response.status);
      const data = await response.json();
      try { localStorage.setItem(cacheKey, JSON.stringify(data)); } catch { /* cache is best effort */ }
      announce({ type: 'read', cacheKey });
      return data;
    });
  }

  function adoptRead(cacheKey) {
    if (!current) return;
    const cached = readCache(cacheKey);
    if (cached && cached.key === current.key && cached.revision === current.revision) {
      current = cached;
      show();
    }
  }

  async function refresh() {
    try {
      current = await fetchRead(group, revision + 1);
      show();
    } catch {
      report('同步断开 · ' + group);
    }
  }

  window.addEventListener('storage', event => {
    if (event.key === STATE_KEY) syncState();
    else if (event.key?.startsWith(READ_CACHE_PREFIX)) adoptRead(event.key);
  });
  if (channel) {
    channel.addEventListener('message', event => {
      const message = event.data;
      if (!message || message.from === TAB_ID) return;
      if (message.type === 'state') syncState();
      else if (message.type === 'read') adoptRead(message.cacheKey);
    });
  }
  // Events cover the normal case; this short poll guarantees the two screens
  // agree within 800 ms even if an event is missed. It never touches the input.
  setInterval(syncState, 300);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) syncState(); });

  window.addEventListener('online', refresh);
  button('calibration', '查看校准依据', async () => {
    // Calibration data is a lazily imported chunk: the overview never downloads
    // it; the request happens only when this panel is opened.
    const index = Number(query.value.match(/\d+/)?.[0] ?? 0);
    const { lookupCalibration } = await import('./calibration.js');
    const [sample, ...points] = lookupCalibration(index);
    const panel = document.createElement('p');
    panel.id = 'calibration-data';
    panel.textContent = sample + ' · ' + points.join(' / ');
    stage.querySelector('#calibration-data')?.remove();
    stage.append(panel);
  });
  button('confirm', '确认读数', confirm);
  button('refresh', '读取当前修订', refresh);
  button('change', '切换当前组', () => { group = group === 'A' ? 'B' : 'A'; refresh(); });
  show();
  if (config.mode === 1 || config.mode === 4) refresh();
}
