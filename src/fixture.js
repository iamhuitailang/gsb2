import { createSync } from './sync.js';

export function fixture({ config, stage, query, button, report }) {
  const channelKey = 'verified-records';
  const stored = () => JSON.parse(localStorage.getItem(channelKey) ?? '{"revision":0,"entries":[]}');
  const initial = stored();
  let entries = initial.entries;
  let revision = initial.revision;
  let group = 'A';
  let current = null;
  let reads = 0;
  let sync = null;

  function show() {
    const list = document.createElement('ul');
    for (const item of entries) {
      const li = document.createElement('li');
      li.textContent = item.group + ' · ' + item.value + ' · r' + item.revision;
      list.append(li);
    }
    stage.replaceChildren(list);
    report(group + '组 · 已确认 ' + entries.length + ' 条', {
      group, revision, entries: entries.map(item => item.value).join('|'), reads,
      shown: current?.key ?? '', shownRevision: current?.revision ?? 0,
    });
  }
  function confirm() {
    const entry = { group, value: query.value, revision: ++revision };
    entries = [...entries, entry];
    localStorage.setItem(channelKey, JSON.stringify({ entries, revision }));
    show();
  }
  // 只接受当前区、且恰好是下一版本的广播，避免跨区数据或跳版本覆盖本地状态。
  function handleIncoming(resource, payload) {
    if (payload?.key !== group || payload.revision !== revision + 1) return;
    current = payload;
    show();
  }
  sync = createSync({
    fetchRevision: (key, rev) => fetch('/api/read?key=' + key + '&rev=' + rev).then(response => {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.json();
    }),
    onData: handleIncoming,
  });
  async function refresh() {
    reads++;
    try {
      // 同区同版本整套记录在标签间共享，最多走一次网络完整读取。
      const payload = await sync.coordinate(group, revision + 1);
      current = payload;
      show();
    } catch {
      report('同步断开 · ' + group);
    }
  }
  window.addEventListener('storage', event => {
    if (event.key !== channelKey) return;
    if (config.mode === 0 || config.mode === 3) return;
    const update = stored();
    if (config.mode === 2) query.value = update.entries.at(-1)?.value ?? query.value;
    entries = update.entries;
    revision = update.revision;
    show();
  });
  window.addEventListener('online', refresh);
  window.addEventListener('pagehide', () => sync.close());
  button('confirm', '确认读数', confirm);
  button('refresh', '读取当前修订', refresh);
  button('change', '切换当前组', () => { group = group === 'A' ? 'B' : 'A'; refresh(); });
  show();
  if (config.mode === 1 || config.mode === 4) refresh();
}
