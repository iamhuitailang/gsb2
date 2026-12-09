export function fixture({ config, stage, query, button, report, metric }) {
  const viewport = document.createElement('div');
  viewport.className = 'scroller';
  viewport.tabIndex = 0;
  viewport.setAttribute('aria-label', config.unit);
  stage.append(viewport);

  // 位置由各历史步自己保存，不依赖浏览器对窗口滚动的默认恢复。
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

  // ---- 版本化完整波形缓存 -------------------------------------------------
  // 缓存键为「曲线组 + 修订号」：同一版本的完整波形在本轮会话最多传输一次；
  // 并发或快速重复打开共用同一个在途请求；失败的键不缓存，允许后续重试。
  const waveCache = new Map(); // key -> 响应 JSON
  const inflight = new Map(); // key -> Promise<响应 JSON>
  const waveKey = (key, rev) => key + '#' + rev;
  let readCount = 0;

  function readWave(key, rev) {
    const cacheKey = waveKey(key, rev);
    const cached = waveCache.get(cacheKey);
    if (cached) return Promise.resolve(cached);
    const pending = inflight.get(cacheKey);
    if (pending) return pending;

    readCount += 1;
    const job = fetch('/api/read?key=' + encodeURIComponent(key) + '&rev=' + rev)
      .then(async response => {
        if (!response.ok) throw new Error('Read failed');
        const data = await response.json();
        waveCache.set(cacheKey, data);
        return data;
      });
    inflight.set(cacheKey, job);
    job.finally(() => {
      if (inflight.get(cacheKey) === job) inflight.delete(cacheKey);
    }).catch(() => {});
    return job;
  }

  // ---- 历史步状态：每个 History 条目对应一个 ViewState ----------------------
  // 记录该步固定的曲线版本、滚动位置和选中的校准记录；前进/后退按条目恢复。
  const views = new Map();
  let stepSeq = 0;
  let current = null; // 当前活动历史步
  let latestRevision = 1; // 「模拟数据修订」推进的最新修订
  let activation = 0; // 活动代次：切换历史步后，旧请求的迟到结果不得落地

  function makeView(key, rev) {
    const view = {
      id: 'step-' + (++stepSeq),
      key,
      rev,
      scrollTop: 0,
      selected: '',
      jobSeq: 0,
      pendingRev: null,
    };
    views.set(view.id, view);
    return view;
  }

  function captureCurrent() {
    if (!current) return;
    current.scrollTop = viewport.scrollTop;
    const selectedRow = viewport.querySelector('[data-record][aria-selected="true"]');
    if (selectedRow) current.selected = selectedRow.dataset.record;
  }

  function publish(view, response, fromCache) {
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
      viewport.scrollTop = view.scrollTop;
      // 再校正一次，抵消替换子节点后的滚动钳制/锚定，保证位置误差不超过 6px。
      requestAnimationFrame(() => {
        if (current === view) viewport.scrollTop = view.scrollTop;
      });
    });
    report(
      view.key + '组 · 当前明细 ' + response.key + ' · 修订 ' + response.revision
        + (fromCache ? ' · 缓存回看' : ''),
      {
        active: view.key,
        shown: response.key,
        revision: String(response.revision),
        requests: String(readCount),
        state: 'ready',
        cached: fromCache ? '1' : '0',
      },
    );
  }

  function reportLoading(view, text) {
    // 不提前写 shown：自动化以 dataset.shown 变为目标组作为「该步明细已渲染」的同步点。
    report(text, {
      active: view.key,
      revision: String(view.rev),
      requests: String(readCount),
      state: 'loading',
      cached: '0',
    });
  }

  // 呈现某个历史步：缓存命中时在当前调用栈内同步渲染，后退/前进下一帧即可见。
  function present(view) {
    captureCurrent();
    const token = ++activation;
    current = view;

    const cached = waveCache.get(waveKey(view.key, view.rev));
    if (cached) {
      publish(view, cached, true);
      return;
    }

    reportLoading(view, view.key + '组读取中');
    readWave(view.key, view.rev)
      .then(data => {
        view.rev = Number(data.revision) || view.rev;
        view.pendingRev = null;
        // 迟到的明细只允许进入缓存，不能改写已经切走的活动历史步。
        if (token !== activation || current !== view) return;
        publish(view, data, false);
      })
      .catch(() => {
        if (token !== activation || current !== view) return;
        if (!waveCache.has(waveKey(view.key, view.rev))) {
          viewport.replaceChildren();
          report('明细未载入', {
            active: view.key,
            shown: view.key,
            revision: String(view.rev),
            requests: String(readCount),
            state: 'error',
            cached: '0',
          });
        } else {
          report('新修订暂不可用，仍显示修订 ' + view.rev + ' 的已缓存校准', {
            active: view.key,
            shown: view.key,
            revision: String(view.rev),
            requests: String(readCount),
            state: 'stale',
            cached: '1',
          });
        }
      });
  }

  // 当前曲线修订推进：新版本到达后原地刷新，滚动位置与选中校准保持不变；
  // 离线导致新版本取不到时保留旧波形，并在重新联网后自动补取。
  function refreshRevision(view, rev) {
    const jobSeq = ++view.jobSeq;
    view.pendingRev = rev;

    const cached = waveCache.get(waveKey(view.key, rev));
    if (cached) {
      view.rev = rev;
      view.pendingRev = null;
      if (current === view) publish(view, cached, true);
      return;
    }

    if (current === view) reportLoading(view, view.key + '组修订 ' + rev + ' 读取中，保留当前位置');
    readWave(view.key, rev)
      .then(data => {
        if (jobSeq !== view.jobSeq) return; // 连续模拟修订时只落地最后一次
        view.rev = rev;
        view.pendingRev = null;
        if (current === view) publish(view, data, false);
      })
      .catch(() => {
        if (jobSeq !== view.jobSeq) return;
        view.pendingRev = rev;
        if (current === view) {
          // 不清空视口：旧校准继续可见、可回看，联网事件会触发补取。
          report('修订 ' + rev + ' 暂不可用，仍显示修订 ' + view.rev + ' 的校准', {
            active: view.key,
            shown: view.key,
            revision: String(view.rev),
            requests: String(readCount),
            state: 'stale',
            cached: '1',
          });
        }
      });
  }

  function openGroup(key) {
    const view = makeView(key, latestRevision);
    history.pushState({ step: view.id, key }, '', '?group=' + encodeURIComponent(key));
    present(view);
  }

  // 「另存当前视图」：同一地址新增一个独立历史步，继承当前位置与选中项，
  // 之后两个同址步骤各自保存自己的滚动位置。
  function saveCurrentAsStep() {
    captureCurrent();
    const source = current;
    const view = makeView(source.key, source.rev);
    view.scrollTop = source.scrollTop;
    view.selected = source.selected;
    history.pushState({ step: view.id, key: view.key }, '', '?group=' + encodeURIComponent(view.key));
    present(view);
  }

  viewport.addEventListener('scroll', () => {
    if (current) current.scrollTop = viewport.scrollTop;
  }, { passive: true });

  viewport.addEventListener('click', event => {
    const row = event.target.closest('[data-record]');
    if (!row || !current) return;
    viewport.querySelector('[aria-selected="true"]')?.setAttribute('aria-selected', 'false');
    row.setAttribute('aria-selected', 'true');
    current.selected = row.dataset.record;
  });

  button('a', 'A组', () => openGroup('A'));
  button('b', 'B组', () => openGroup('B'));
  button('next-step', '另存当前视图', saveCurrentAsStep);
  button('revise', '模拟数据修订', () => {
    latestRevision += 1;
    if (current) refreshRevision(current, latestRevision);
  });
  query.addEventListener('change', () => openGroup(query.value.startsWith('B') ? 'B' : 'A'));

  window.addEventListener('popstate', event => {
    const state = event.state;
    let view = state && state.step ? views.get(state.step) : null;
    if (!view) {
      // 兜底：状态缺失（如外部改写历史）时按地址组名重建步骤。
      const key = new URL(location.href).searchParams.get('group') ?? 'A';
      view = makeView(key, latestRevision);
      history.replaceState({ step: view.id, key }, '', location.href);
    }
    present(view);
  });

  window.addEventListener('online', () => {
    const view = current;
    if (!view) return;
    const wanted = view.pendingRev ?? latestRevision;
    if (Number(wanted) > view.rev) refreshRevision(view, Number(wanted));
  });

  window.addEventListener('pageshow', () => {
    if (current) viewport.scrollTop = current.scrollTop;
  });

  // 冷启动按地址 ?group= 进入；保留 config.mode === 2 时入口组的兼容选择。
  const entry = new URL(location.href).searchParams.get('group');
  const startKey = config.mode === 2 && entry && entry !== 'A' ? 'A' : (entry ?? 'A');
  const boot = makeView(startKey, 1);
  history.replaceState({ step: boot.id, key: startKey }, '', location.href);
  present(boot);
}
