const CACHE_TTL_MS = 5 * 60 * 1000;

export function fixture({ config, stage, query, button, report, metric }) {
  const viewport = document.createElement('div');
  viewport.className = 'scroller';
  viewport.tabIndex = 0;
  viewport.setAttribute('aria-label', config.unit);
  stage.append(viewport);

  // 数据修订号：模拟服务端当前最新修订，缓存仅在同修订内有效。
  let revision = 1;
  // 明细缓存按「组 + 修订」隔离，换组绝不串读，修订推进后旧键自然失效。
  const cache = new Map();
  // 每次导航一个令牌，迟到的旧响应不允许覆盖当前视图。
  let session = 0;
  // 当前历史条目（含各自的筛选、滚动位置与选中样件）。
  let current = null;
  let controller = null;

  function cacheKey(key, rev) {
    return key + ':' + rev;
  }
  function readCache(key, rev) {
    const entry = cache.get(cacheKey(key, rev));
    if (!entry) return null;
    if (performance.now() - entry.fetchedAt > CACHE_TTL_MS) {
      cache.delete(cacheKey(key, rev));
      return null;
    }
    return entry.response;
  }
  function writeCache(response) {
    cache.set(cacheKey(response.key, response.revision), { response, fetchedAt: performance.now() });
  }
  // 离开当前条目前持久化其视图状态，供前进/后退原样还原。
  function persistCurrent() {
    if (!current) return;
    current.scrollTop = viewport.scrollTop;
    history.replaceState({ ...current }, '', '?group=' + current.key);
  }
  // 滚动过程中节流写回当前历史条目，保证中途前进/后退也能还原真实位置。
  let scrollScheduled = false;
  function schedulePersist() {
    if (scrollScheduled) return;
    scrollScheduled = true;
    requestAnimationFrame(() => {
      scrollScheduled = false;
      persistCurrent();
    });
  }
  function render(response, entry) {
    metric('history-render', () => {
      const table = document.createElement('table');
      for (const row of response.rows) {
        const tr = table.insertRow();
        tr.dataset.record = row.id;
        tr.setAttribute('aria-selected', String(row.id === entry.selected));
        tr.insertCell().textContent = row.id;
        tr.insertCell().textContent = config.unit;
        tr.insertCell().textContent = row.value;
      }
      viewport.replaceChildren(table);
      viewport.scrollTop = entry.scrollTop;
    });
    report(response.key + '组 · 当前明细 ' + response.key + ' · 修订 ' + response.revision, {
      active: response.key, shown: response.key, revision: response.revision, state: 'ready',
    });
  }
  // 按当前修订读取：缓存命中时同步渲染（无网络往返），过期或缺失才发起传输。
  function load(entry) {
    const token = ++session;
    controller?.abort();
    const cached = readCache(entry.key, revision);
    if (cached) {
      render(cached, entry);
      return;
    }
    report(entry.key + '组读取中', { active: entry.key, state: 'loading' });
    controller = new AbortController();
    fetch('/api/read?key=' + entry.key + '&rev=' + revision, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error('Read failed');
        const payload = await response.json();
        if (token !== session) return; // 已有更新的导航，丢弃迟到响应
        writeCache(payload);
        render(payload, entry);
      })
      .catch(error => {
        if (error.name === 'AbortError' || token !== session) return;
        viewport.replaceChildren();
        report('明细未载入', { state: 'error' });
      });
  }
  // 还原一个历史条目：缓存命中时同步渲染（无网络往返），过期或缺失才按当前修订拉取。
  function restore(entry, push) {
    if (push) persistCurrent();
    current = entry;
    if (push) history.pushState({ ...entry }, '', '?group=' + entry.key);
    else history.replaceState({ ...entry }, '', '?group=' + entry.key);
    query.value = entry.key + '-017';
    load(entry);
  }
  function open(key, push = true) {
    restore({ key, scrollTop: 0, selected: '' }, push);
  }
  viewport.addEventListener('click', event => {
    const row = event.target.closest('[data-record]');
    if (!row) return;
    viewport.querySelector('[aria-selected=true]')?.setAttribute('aria-selected', 'false');
    current.selected = row.dataset.record;
    row.setAttribute('aria-selected', 'true');
    persistCurrent();
  });
  viewport.addEventListener('scroll', schedulePersist, { passive: true });
  button('a', 'A组', () => open('A'));
  button('b', 'B组', () => open('B'));
  button('next-step', '另存当前视图', () => open(current.key));
  button('revise', '模拟数据修订', () => {
    revision++;
    // 修订推进：当前条目按新修订重新拉取，旧修订缓存不再有效。
    load(current);
  });
  query.addEventListener('change', () => open(query.value.startsWith('B') ? 'B' : 'A'));
  window.addEventListener('popstate', event => {
    const key = new URL(location.href).searchParams.get('group') ?? 'A';
    const state = event.state ?? { key, scrollTop: 0, selected: '' };
    current = { key: state.key ?? key, scrollTop: state.scrollTop ?? 0, selected: state.selected ?? '' };
    query.value = current.key + '-017';
    load(current);
  });
  const entry = new URL(location.href).searchParams.get('group') ?? 'A';
  // 直达分享地址：仅发一次明细请求，不预先制造同组的重复条目。
  current = { key: entry, scrollTop: 0, selected: '' };
  history.replaceState({ ...current }, '', '?group=' + entry);
  query.value = entry + '-017';
  load(current);
}
