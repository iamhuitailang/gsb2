export function fixture({ config, stage, query, button, report, metric }) {
  const viewport = document.createElement('div');
  viewport.className = 'scroller';
  viewport.tabIndex = 0;
  viewport.setAttribute('aria-label', config.unit);
  stage.append(viewport);
  let revision = 1;
  let active = '';
  let selected = '';
  let request = 0;

  function render(response) {
    metric('history-render', () => {
      const table = document.createElement('table');
      for (const row of response.rows) {
        const tr = table.insertRow();
        tr.dataset.record = row.id;
        tr.setAttribute('aria-selected', String(row.id === selected));
        tr.insertCell().textContent = row.id;
        tr.insertCell().textContent = config.unit;
        tr.insertCell().textContent = row.value;
      }
      viewport.replaceChildren(table);
      viewport.scrollTop = 0;
    });
    report(active + '组 · 当前明细 ' + response.key + ' · 修订 ' + response.revision, {
      active, shown: response.key, revision: response.revision, requests: request, state: 'ready',
    });
  }
  async function open(key, push = true) {
    active = key;
    selected = '';
    if (push) history.pushState({ key }, '', '?group=' + key);
    report(key + '组读取中', { active, state: 'loading', requests: ++request });
    try {
      const response = await fetch('/api/read?key=' + key + '&rev=' + revision);
      if (!response.ok) throw new Error('Read failed');
      render(await response.json());
    } catch {
      viewport.replaceChildren();
      report('明细未载入', { state: 'error' });
    }
  }
  viewport.addEventListener('click', event => {
    const row = event.target.closest('[data-record]');
    if (!row) return;
    viewport.querySelector('[aria-selected=true]')?.setAttribute('aria-selected', 'false');
    selected = row.dataset.record;
    row.setAttribute('aria-selected', 'true');
  });
  button('a', 'A组', () => open('A'));
  button('b', 'B组', () => open('B'));
  button('next-step', '另存当前视图', () => open(active));
  button('revise', '模拟数据修订', () => { revision++; open(active, false); });
  query.addEventListener('change', () => open(query.value.startsWith('B') ? 'B' : 'A'));
  window.addEventListener('popstate', () => open(new URL(location.href).searchParams.get('group') ?? 'A', false));
  const entry = new URL(location.href).searchParams.get('group');
  if (config.mode === 2 && entry && entry !== 'A') open('A', false);
  open(entry ?? 'A', false);
}
