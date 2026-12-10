export function fixture({ config, stage, query, button, report, metric }) {
  const viewport = document.createElement('div');
  viewport.className = 'scroller';
  viewport.tabIndex = 0;
  viewport.setAttribute('aria-label', config.unit);
  stage.append(viewport);
  let revision = 1;
  let active = '';
  let request = 0;

  // 每个历史条目独立的视图状态（滚动位置、选中记录）
  const views = new Map();
  // 同组同修订的明细缓存，以及进行中的读取请求（快速往返只发一次）
  const cache = new Map();
  const inflight = new Map();
  const session = Math.random().toString(36).slice(2);
  let serial = 0;
  const newHid = () => session + '-' + (++serial);

  function viewFor(hid) {
    let view = views.get(hid);
    if (!view) {
      view = { top: 0, selected: '' };
      views.set(hid, view);
    }
    return view;
  }

  function cacheKey(key, rev) {
    return key + '@' + rev;
  }

  let restoring = false;

  function render(response, view) {
    metric('history-render', () => {
      const table = document.createElement('table');
      for (const row of response.rows) {
        const tr = table.insertRow();
        tr.dataset.record = row.id;
        tr.setAttribute('aria-selected', String(row.id === view.selected));
        tr.insertCell().textContent = row.id;
        tr.insertCell().textContent = config.unit;
        tr.insertCell().textContent = row.value;
      }
      viewport.replaceChildren(table);
      // 同步恢复原位置，避免异步帧造成的可见区域跳动；
      // 恢复期间的程序化滚动事件不得回写视图状态
      restoring = true;
      viewport.scrollTop = view.top;
      // 保存最终生效的位置（超出可滚动范围时浏览器会钳制）
      view.top = viewport.scrollTop;
      requestAnimationFrame(() => { restoring = false; });
    });
    report(active + '组 · 当前明细 ' + response.key + ' · 修订 ' + response.revision, {
      active, shown: response.key, revision: response.revision, requests: request, state: 'ready',
    });
  }

  function fetchDetail(key, rev) {
    const ckey = cacheKey(key, rev);
    const hit = cache.get(ckey);
    if (hit) return Promise.resolve(hit);
    const pending = inflight.get(ckey);
    if (pending) return pending;
    const promise = fetch('/api/read?key=' + key + '&rev=' + rev)
      .then(async response => {
        if (!response.ok) throw new Error('Read failed');
        const detail = await response.json();
        cache.set(ckey, detail);
        return detail;
      })
      .finally(() => inflight.delete(ckey));
    inflight.set(ckey, promise);
    request++;
    return promise;
  }

  async function open(key, push = true) {
    active = key;
    let hid = history.state?.hid;
    if (!hid) {
      hid = newHid();
      history.replaceState({ ...(history.state ?? {}), key, hid }, '', location.href);
    } else if (push) {
      hid = newHid();
      history.pushState({ key, hid }, '', '?group=' + key);
    }
    const view = viewFor(hid);
    const generation = open.generation = (open.generation ?? 0) + 1;
    report(key + '组读取中', { active, state: 'loading', requests: request });
    try {
      const response = await fetchDetail(key, revision);
      // 迟到响应只进缓存；当前记录由最新一次 open 负责渲染
      if (generation !== open.generation) return;
      render(response, view);
    } catch {
      if (generation !== open.generation) return;
      viewport.replaceChildren();
      report('明细未载入', { state: 'error' });
    }
  }

  viewport.addEventListener('scroll', () => {
    if (restoring) return;
    const hid = history.state?.hid;
    if (hid) viewFor(hid).top = viewport.scrollTop;
  }, { passive: true });

  viewport.addEventListener('click', event => {
    const row = event.target.closest('[data-record]');
    if (!row) return;
    const hid = history.state?.hid;
    if (!hid) return;
    const view = viewFor(hid);
    viewport.querySelector('[aria-selected=true]')?.setAttribute('aria-selected', 'false');
    view.selected = row.dataset.record;
    row.setAttribute('aria-selected', 'true');
  });

  button('a', 'A组', () => open('A'));
  button('b', 'B组', () => open('B'));
  button('next-step', '另存当前视图', () => open(active));
  button('revise', '模拟数据修订', () => { revision++; open(active, false); });
  query.addEventListener('change', () => open(query.value.startsWith('B') ? 'B' : 'A'));
  window.addEventListener('popstate', () =>
    open(new URL(location.href).searchParams.get('group') ?? 'A', false));

  const entry = new URL(location.href).searchParams.get('group');
  // 串行初始化：先确保默认分组可读（慢网络兜底），再进入 URL 指定分组
  (async () => {
    if (config.mode === 2 && entry && entry !== 'A') await open('A', false);
    open(entry ?? 'A', false);
  })();
}
