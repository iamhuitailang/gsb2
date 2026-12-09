import { lookupCalibration } from './calibration.js';

export function fixture({ config, stage, query, button, report }) {
  button('calibration', '查看校准依据', () => {
    const index = Number(query.value.match(/\d+/)?.[0] ?? 0);
    const [sample, ...points] = lookupCalibration(index);
    const panel = document.createElement('p');
    panel.id = 'calibration-data';
    panel.textContent = sample + ' · ' + points.join(' / ');
    stage.querySelector('#calibration-data')?.remove();
    stage.append(panel);
  });
  const channelKey = 'verified-records';
  const stored = () => JSON.parse(localStorage.getItem(channelKey) ?? '{"revision":0,"entries":[]}');
  const initial = stored();
  let entries = initial.entries;
  let revision = initial.revision;
  let group = 'A';
  let current = null;
  let reads = 0;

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
  async function refresh() {
    reads++;
    try {
      const response = await fetch('/api/read?key=' + group + '&rev=' + (revision + 1));
      if (!response.ok) return;
      current = await response.json();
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
  button('confirm', '确认读数', confirm);
  button('refresh', '读取当前修订', refresh);
  button('change', '切换当前组', () => { group = group === 'A' ? 'B' : 'A'; refresh(); });
  show();
  if (config.mode === 1 || config.mode === 4) refresh();
}
