export function fixture({ config, stage, query, button, report, metric }) {
  const url = new URL(location.href);
  let phase = url.searchParams.get('phase') ?? 'old';
  let activeGroup = url.searchParams.get('group') ?? 'A';
  const shellParam = url.searchParams.get('shell');
  const preferredShell = shellParam === null ? null : Number(shellParam);
  query.value = url.searchParams.get('value') ?? '17';

  const partUrl = (part, version, currentPhase) =>
    '/api/module.mjs?part=' + part + '&version=' + version + '&phase=' + currentPhase;

  // 部署信息按发布窗口缓存, 同一窗口内不重复询问; 窗口交替时缓存整体失效。
  const deploymentCache = new Map();
  function fetchDeployment(currentPhase) {
    if (!deploymentCache.has(currentPhase)) {
      deploymentCache.set(currentPhase, fetch('/api/deployment?phase=' + currentPhase)
        .then(res => {
          if (!res.ok) throw new Error('deployment ' + res.status);
          return res.json();
        })
        .catch(err => {
          deploymentCache.delete(currentPhase);
          throw err;
        }));
    }
    return deploymentCache.get(currentPhase);
  }

  // 同一版本的同种资源全局只下载一份: 进行中的下载共享同一个 promise,
  // 成功的模块按 (窗口, 部件, 版本) 复用, 失败的条目逐出以便重试。
  const moduleCache = new Map();
  function loadModule(part, version, currentPhase) {
    const key = currentPhase + '|' + part + '|' + version;
    if (!moduleCache.has(key)) {
      const task = import(partUrl(part, version, currentPhase)).catch(err => {
        moduleCache.delete(key);
        throw err;
      });
      moduleCache.set(key, task);
    }
    return moduleCache.get(key);
  }

  // 按部署窗口的可用版本依次回退, 计算与图例共用同一个解析出的版本,
  // 保证每个结果与其图例版本始终一致; 全部不可用时抛错进入恢复状态。
  async function resolveVersion(wanted, currentPhase, available) {
    const candidates = [];
    for (const version of [wanted, ...available]) {
      if (Number.isInteger(version) && !candidates.includes(version)) candidates.push(version);
    }
    let lastError;
    for (const version of candidates) {
      try {
        await Promise.all([
          loadModule('calculation', version, currentPhase),
          loadModule('legend', version, currentPhase),
        ]);
        return version;
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError ?? new Error('no available version');
  }

  // 每个分组持有独立状态, 后到的结果只写自己的面板, 不覆盖另一个分组。
  const groups = new Map();
  const groupOrder = ['A', 'B'];
  for (const name of groupOrder) {
    const panel = document.createElement('div');
    panel.className = 'group-panel';
    panel.dataset.group = name;
    stage.append(panel);
    groups.set(name, {
      name, panel, seq: 0, loading: false,
      calcVersion: null, legendVersion: null, value: null, hole: null,
    });
  }

  function renderOverview() {
    for (const [, g] of groups) {
      if (g.seq > 0) continue;
      g.panel.textContent = g.name + '组 · 勘探孔 ' + query.value + ' · 概览(未取专用计算与图例)';
      g.panel.dataset.state = 'overview';
    }
  }

  function renderGroup(g) {
    if (g.loading) {
      g.panel.dataset.state = 'loading';
      g.panel.textContent = g.name + '组 / 勘探孔 ' + g.hole + ' / 读取中…';
      return;
    }
    if (g.calcVersion === null) {
      g.panel.dataset.state = 'error';
      g.panel.textContent = g.name + '组 / 勘探孔 ' + g.hole + ' / 专用功能暂不可用, 可重试恢复';
      return;
    }
    g.panel.dataset.state = 'ready';
    g.panel.textContent = g.name + '组 / ' + g.value + ' / 图例版本 ' + g.legendVersion;
  }

  function syncStatus() {
    const g = groups.get(activeGroup);
    const retry = document.getElementById('retry');
    if (g.loading) {
      report('读取中 · ' + g.name, { group: g.name, phase, state: 'loading' });
    } else if (g.panel.dataset.state === 'stale') {
      report('版本已更新 · ' + g.name, { group: g.name, phase, state: 'stale' });
    } else if (g.calcVersion === null && g.seq > 0) {
      report('读取失败 · ' + g.name, { group: g.name, phase, state: 'error' });
    } else if (g.calcVersion !== null) {
      report('已打开 ' + g.name, {
        group: g.name, phase, calculation: g.calcVersion, legend: g.legendVersion,
        value: g.value, state: 'ready',
      });
    } else {
      report('概览 · ' + g.name + '组', { group: g.name, phase, state: 'overview' });
    }
    retry.hidden = g.panel.dataset.state !== 'error';
  }

  async function open(name) {
    const g = groups.get(name);
    const seq = ++g.seq;
    const currentPhase = phase;
    const hole = query.value;
    g.hole = hole;
    g.loading = true;
    g.calcVersion = null;
    g.legendVersion = null;
    renderGroup(g);
    syncStatus();
    try {
      const started = performance.now();
      const deployment = await fetchDeployment(currentPhase);
      if (seq !== g.seq) return;
      const wanted = preferredShell ?? deployment.current;
      // 先解析出计算与图例共同可用的版本, 再并行取模块, 二者版本必然一致。
      const version = await resolveVersion(wanted, currentPhase, deployment.available);
      if (seq !== g.seq) return;
      const [calculation, legend] = await Promise.all([
        loadModule('calculation', version, currentPhase),
        loadModule('legend', version, currentPhase),
      ]);
      if (seq !== g.seq) return;
      const raw = Number(String(hole).replace(/[^\d.-]/g, '')) || 0;
      const value = metric('calculation', () => raw * calculation.factor);
      g.calcVersion = version;
      g.legendVersion = version;
      g.value = value;
      g.loading = false;
      g.panel.dataset.elapsed = String(Math.round(performance.now() - started));
      renderGroup(g);
      syncStatus();
    } catch {
      if (seq !== g.seq) return;
      g.loading = false;
      g.calcVersion = null;
      g.legendVersion = null;
      renderGroup(g);
      syncStatus();
    }
  }

  button('open', '打开专用工具', () => open(activeGroup));
  button('change', '切换试验分组', () => {
    activeGroup = activeGroup === 'A' ? 'B' : 'A';
    open(activeGroup);
  });
  button('publish', '模拟发布', () => {
    phase = config.mode === 1 ? 'mixed' : config.mode === 2 ? 'partial' : 'ready';
    // 窗口交替: 旧窗口的部署信息与模块缓存整体作废, 避免新旧版本串用。
    deploymentCache.clear();
    moduleCache.clear();
    for (const [, g] of groups) {
      g.seq++;
      g.loading = false;
      g.calcVersion = null;
      g.legendVersion = null;
      g.panel.dataset.state = 'stale';
      g.panel.textContent = g.name + '组 / 勘探孔 ' + g.hole + ' / 版本已更新, 请重新打开';
    }
    report('发布状态已切换', { phase, state: 'publish' });
    syncStatus();
  });
  // 失败窗口的可继续操作入口: 按当前分组重新尝试加载。
  button('retry', '重试恢复', () => {
    const g = groups.get(activeGroup);
    if (g.panel.dataset.state === 'error') open(activeGroup);
  });

  // 概览只展示勘探孔信息, 不触发任何专用计算/图例请求。
  query.addEventListener('input', () => {
    if (groups.get(activeGroup).seq === 0) renderOverview();
  });
  renderOverview();
  syncStatus();
  if (url.searchParams.has('tool')) open(activeGroup);
}
