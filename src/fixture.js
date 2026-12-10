export function fixture({ config, stage, query, button, report }) {
  const channelKey = 'verified-records';
  const batchPrefix = 'verified-batch:';
  const groupKey = 'verified-group';
  const queryKey = 'verified-query';
  const currentKey = 'verified-currents';
  const writeLock = 'verified-records-write';
  const batchWriteLock = 'verified-batch-write';
  // Modes 0 and 3 keep their tabs isolated; the rest share the confirmed log.
  const crossTab = config.mode !== 0 && config.mode !== 3;
  // Only these modes read full sample batches; mode 2 just mirrors the last value.
  const batchModes = config.mode === 1 || config.mode === 4;
  const tabId = Math.random().toString(36).slice(2);
  const channel = typeof BroadcastChannel === 'function' && crossTab
    ? new BroadcastChannel('verified-records-sync') : null;

  const get = (storage, key) => {
    try { return storage.getItem(key); } catch { return null; }
  };
  const getJSON = (storage, key) => {
    try { return JSON.parse(get(storage, key) ?? 'null'); } catch { return null; }
  };
  const set = (storage, key, value) => {
    try { storage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value)); } catch {}
  };
  const remove = (storage, key) => {
    try { storage.removeItem(key); } catch {}
  };
  const isBatch = data => data && typeof data.key === 'string'
    && Number.isFinite(Number(data.revision)) && Array.isArray(data.rows);
  const revisionOf = data => Number(data?.revision ?? 0);

  // Union of revision logs keyed by revision, so a tab that missed revisions while
  // asleep fills them back in instead of replacing the log with its older copy.
  function merge(first = [], second = []) {
    const seen = new Map();
    for (const item of [...first, ...second]) {
      const revision = Number(item?.revision);
      if (!item || !Number.isFinite(revision)) continue;
      seen.set(revision, { ...item, revision });
    }
    return [...seen.values()].sort((a, b) => a.revision - b.revision);
  }
  function readShared() {
    const value = getJSON(localStorage, channelKey);
    const entries = merge(Array.isArray(value?.entries) ? value.entries : []);
    const revision = Math.max(Number(value?.revision) || 0, entries.at(-1)?.revision ?? 0);
    return { entries, revision };
  }
  function withLock(name, task) {
    if (typeof navigator !== 'undefined' && navigator.locks?.request) {
      return navigator.locks.request(name, task);
    }
    return Promise.resolve().then(task);
  }

  const initial = readShared();
  let entries = initial.entries;
  let revision = initial.revision;
  // Selection lives in this tab: the other page must never move this page off its
  // group or replace the item this page is showing.
  let group = get(sessionStorage, groupKey) === 'B' ? 'B' : 'A';
  const savedQuery = get(sessionStorage, queryKey);
  if (savedQuery !== null) query.value = savedQuery;
  // Last shown batch per group, so switching away and back keeps each selection.
  // A stored batch ahead of the live revision can only be leftover state.
  const lastShown = new Map();
  const storedCurrents = getJSON(sessionStorage, currentKey);
  if (storedCurrents && typeof storedCurrents === 'object') {
    for (const [key, data] of Object.entries(storedCurrents)) {
      if (isBatch(data) && data.key === key && revisionOf(data) <= revision + 1) lastShown.set(key, data);
    }
  }
  let current = lastShown.get(group) ?? null;
  let reads = 0;
  let seq = 0;
  let shownSignature = null;
  let lastTick = Date.now();

  // Service revision to read after the last confirmed one.
  const targetRevision = () => revision + 1;

  function show() {
    // The shown state is a small immutable snapshot; skip rebuilding the same
    // nodes when nothing about it changed.
    const signature = [
      group, revision, reads, current?.key ?? '', revisionOf(current),
      entries.map(item => item.revision + ':' + item.value).join(','),
    ].join('|');
    if (signature === shownSignature) return;
    shownSignature = signature;
    const list = document.createElement('ul');
    for (const item of entries) {
      const li = document.createElement('li');
      li.textContent = item.group + ' · ' + item.value + ' · r' + item.revision;
      list.append(li);
    }
    stage.replaceChildren(list);
    report(group + '组 · 已确认 ' + entries.length + ' 条', {
      group, revision, entries: entries.map(item => item.value).join('|'), reads,
      shown: current?.key ?? '', shownRevision: revisionOf(current),
    });
  }
  function setCurrent(data) {
    current = data || null;
    if (current) lastShown.set(current.key, current);
    else lastShown.delete(group);
    const saved = Object.fromEntries(lastShown);
    if (Object.keys(saved).length) set(sessionStorage, currentKey, saved);
    else remove(sessionStorage, currentKey);
  }

  // Merge the cross-tab log; a waking tab keeps every revision it already has.
  async function pullShared() {
    return withLock(writeLock, () => {
      const latest = readShared();
      const merged = merge(entries, latest.entries);
      const nextRevision = Math.max(revision, latest.revision, merged.at(-1)?.revision ?? 0);
      const changed = merged.length !== entries.length || nextRevision !== revision;
      entries = merged;
      revision = nextRevision;
      const canonical = JSON.stringify({ entries, revision });
      if (canonical !== JSON.stringify({ entries: latest.entries, revision: latest.revision })) {
        set(localStorage, channelKey, { entries, revision });
      }
      return changed;
    });
  }
  async function confirm() {
    const value = query.value;
    const selected = group;
    set(sessionStorage, queryKey, value);
    // Read-modify-write under one lock: a stale tab can neither resurrect an older
    // log nor reuse a revision number another tab already took.
    const result = await withLock(writeLock, () => {
      const base = readShared();
      const known = merge(entries, base.entries);
      const nextRevision = Math.max(revision, base.revision, known.at(-1)?.revision ?? 0) + 1;
      const next = {
        entries: merge(known, [{ group: selected, value, revision: nextRevision }]),
        revision: nextRevision,
      };
      set(localStorage, channelKey, next);
      return next;
    });
    entries = result.entries;
    revision = result.revision;
    show();
    return result;
  }

  const batchKey = (key, target) => batchPrefix + key + ':' + target;
  function cachedBatch(key, target) {
    const data = getJSON(localStorage, batchKey(key, target));
    return isBatch(data) && data.key === key && revisionOf(data) === Number(target) ? data : null;
  }
  async function rememberBatch(data) {
    await withLock(batchWriteLock, () => {
      // One copy per group + revision in the shared store; the other page reads it
      // from here instead of asking the service again.
      set(localStorage, batchKey(data.key, data.revision), data);
      const batchKeys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith(batchPrefix)) batchKeys.push(key);
      }
      const revisionOfKey = key => Number(key.slice(batchPrefix.length).split(':')[1]) || 0;
      for (const key of batchKeys.sort((a, b) => revisionOfKey(a) - revisionOfKey(b)).slice(0, -8)) {
        remove(localStorage, key);
      }
    });
  }
  // Exactly one page fetches a given group + revision; the other waits on the lock
  // and then picks the same batch out of the shared store.
  async function obtainBatch(key, target) {
    const hit = cachedBatch(key, target);
    if (hit) return hit;
    return withLock('verified-read:' + key + ':' + target, async () => {
      const shared = cachedBatch(key, target);
      if (shared) return shared;
      reads++;
      const response = await fetch('/api/read?key=' + encodeURIComponent(key) + '&rev=' + target);
      if (!response.ok) return null;
      const data = await response.json();
      // Trust only the exact revision asked for; anything else is a stale body.
      if (!isBatch(data) || data.key !== key || revisionOf(data) !== target) return null;
      await rememberBatch(data);
      // The signal carries no rows: the payload crosses the wire only once.
      channel?.postMessage({ type: 'batch', key, revision: target, from: tabId });
      return data;
    });
  }

  // Catch up to the current revision: fill in missed revisions, then fetch a full
  // batch only when the one on screen is missing or older.
  async function sync() {
    const ticket = ++seq;
    await pullShared();
    if (ticket !== seq) return;
    const targetGroup = group;
    const target = targetRevision();
    if (current && current.key === targetGroup && revisionOf(current) >= target) {
      show();
      return;
    }
    let data = null;
    try {
      data = await obtainBatch(targetGroup, target);
    } catch {
      if (ticket === seq) report('同步断开 · ' + targetGroup);
      return;
    }
    if (ticket !== seq || group !== targetGroup || !data) return;
    // A slow or late response must never replace newer values on screen.
    if (revisionOf(data) < target) return;
    if (current && current.key === targetGroup && revisionOf(data) < revisionOf(current)) return;
    setCurrent(data);
    show();
  }
  // Wake signals merge the log first so the display is corrected immediately.
  function catchUp() {
    return (batchModes ? sync() : pullShared().then(show)).catch(() => report('同步断开 · ' + group));
  }

  window.addEventListener('storage', event => {
    if (event.key !== channelKey) return;
    if (!crossTab) return;
    if (config.mode === 2) {
      // Mode 2 mirrors the latest confirmed value, merged so it cannot go backwards.
      const update = readShared();
      query.value = update.entries.at(-1)?.value ?? query.value;
      entries = merge(entries, update.entries);
      revision = Math.max(revision, update.revision, entries.at(-1)?.revision ?? 0);
      show();
      return;
    }
    catchUp();
  });
  window.addEventListener('online', () => catchUp());
  // A frozen/backgrounded tab misses storage events, so every wake signal funnels
  // into one catch-up; the sequence guard drops the redundant ones.
  window.addEventListener('pageshow', event => { if (event.persisted) catchUp(); });
  document.addEventListener('resume', () => catchUp());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') catchUp();
  });
  window.addEventListener('focus', () => {
    if (document.visibilityState !== 'hidden') catchUp();
  });
  if (crossTab) {
    // Safety net for a freeze that emits no wake event: a tick that arrives far
    // later than its schedule means the page just resumed. The gap check keeps the
    // steady-state cost to two comparisons; the backlog is handled in ~250 ms.
    setInterval(() => {
      const now = Date.now();
      const gap = now - lastTick;
      lastTick = now;
      if (gap > 500 && document.visibilityState !== 'hidden') catchUp();
    }, 250);
  }
  if (channel) channel.onmessage = event => {
    const message = event.data;
    if (!message || message.type !== 'batch' || message.from === tabId) return;
    if (message.key !== group) return;
    const incoming = Number(message.revision);
    if (!Number.isFinite(incoming) || incoming <= revisionOf(current)) return;
    const data = cachedBatch(group, incoming);
    if (!data) { catchUp(); return; }
    setCurrent(data);
    show();
  };
  query.addEventListener('input', () => set(sessionStorage, queryKey, query.value));

  button('confirm', '确认读数', () => {
    confirm()
      .then(result => (batchModes ? sync() : result))
      .catch(() => report('确认失败 · ' + group));
  });
  button('refresh', '读取当前修订', () => catchUp());
  button('change', '切换当前组', () => {
    group = group === 'A' ? 'B' : 'A';
    set(sessionStorage, groupKey, group);
    // Each group keeps its own last shown batch; switching back reuses it, and a
    // batch that is now behind gets replaced by the fetch below.
    current = lastShown.get(group) ?? null;
    show();
    return catchUp();
  });
  show();
  if (batchModes) catchUp();
}
