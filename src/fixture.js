export function fixture({ config, stage, query, button, report, metric }) {
  const url = new URL(location.href);
  let phase = url.searchParams.get('phase') ?? 'old';
  let group = url.searchParams.get('group') ?? 'A';
  const shell = Number(url.searchParams.get('shell') ?? (config.mode === 2 ? 2 : 1));
  query.value = url.searchParams.get('value') ?? '17';

  // 会话内模块缓存：同一份 (部件, 版本) 计算资源在当前页面只传输一次。
  // 成功的模块命名空间直接复用；404 版本按发布阶段记入 dead，后续打开直接跳过；
  // 网络级失败不标记，恢复重试时换 URL 重新发起。
  const moduleCache = new Map();
  const failureAttempts = new Map();
  const dead = new Set();
  const deploymentCache = new Map();
  let openSeq = 0;

  const moduleUrl = (part, version, attempt) =>
    '/api/module.mjs?part=' + part + '&version=' + version + '&phase=' + phase
      + (attempt > 0 ? '&attempt=' + attempt : '');

  // 单次 fetch 完成探测与下载：动态 import 拿不到 404 状态，且模块响应为 no-store，
  // 先 fetch 再以 Blob URL 导入可保证每份资源全程只有一次网络传输。
  async function loadModule(part, version) {
    const key = part + '@' + version;
    const cached = moduleCache.get(key);
    if (cached) return cached;
    const attempt = failureAttempts.get(key) ?? 0;
    const requestPhase = phase;
    const loading = (async () => {
      const res = await fetch(moduleUrl(part, version, attempt));
      if (!res.ok) {
        const err = new Error('module ' + key + ' http ' + res.status);
        err.httpStatus = res.status;
        throw err;
      }
      const objectUrl = URL.createObjectURL(await res.blob());
      try {
        return await import(objectUrl);
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    })().then(
      mod => {
        failureAttempts.delete(key);
        return mod;
      },
      err => {
        moduleCache.delete(key);
        if (err.httpStatus === 404 || err.httpStatus === 410) dead.add(requestPhase + '|' + key);
        else failureAttempts.set(key, attempt + 1);
        throw err;
      },
    );
    moduleCache.set(key, loading);
    return loading;
  }

  async function getDeployment() {
    const cached = deploymentCache.get(phase);
    if (cached) return cached;
    const loading = fetch('/api/deployment?phase=' + encodeURIComponent(phase))
      .then(res => {
        if (!res.ok) throw new Error('deployment ' + res.status);
        return res.json();
      })
      .catch(err => {
        deploymentCache.delete(phase);
        throw err;
      });
    deploymentCache.set(phase, loading);
    return loading;
  }

  // 深链固定的 shell 版本优先（保留原换算参数语义），部署信息给出的当前/可用版本依次回退。
  function versionCandidates(part, deployment) {
    const candidates = [];
    const push = version => {
      if (Number.isInteger(version) && !candidates.includes(version)) candidates.push(version);
    };
    if (config.mode === 1 && phase === 'mixed' && part === 'legend') push(2);
    push(shell);
    if (deployment) {
      push(deployment.current);
      for (const version of deployment.available) push(version);
    }
    return candidates;
  }

  async function loadPart(part, deployment) {
    let lastError;
    for (const version of versionCandidates(part, deployment)) {
      if (dead.has(phase + '|' + part + '@' + version)) continue;
      try {
        return await loadModule(part, version);
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError ?? new Error('no available version for ' + part);
  }

  function showRecovery(selection) {
    stage.textContent = '';
    const panel = document.createElement('div');
    panel.className = 'recovery';
    const text = document.createElement('span');
    text.textContent = '专用功能暂不可用';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.id = 'retry';
    retry.textContent = '重试恢复';
    retry.addEventListener('click', open);
    panel.append(text, retry);
    stage.append(panel);
    report('等待恢复 · ' + selection, { group: selection, state: 'recoverable' });
  }

  async function open() {
    const seq = ++openSeq;
    const selection = group;
    const started = performance.now();
    stage.textContent = '';
    report('读取中 · ' + selection);
    try {
      // 部署信息仅在打开工具时拉取，概览冷开不会触发任何专用资源请求。
      const deployment = await getDeployment().catch(() => null);
      const [calculation, legend] = await Promise.all([
        loadPart('calculation', deployment),
        loadPart('legend', deployment),
      ]);
      if (seq !== openSeq) return;
      const raw = Number(query.value.replace(/[^\d.-]/g, '')) || 0;
      const value = metric('calculation', () => raw * calculation.factor);
      stage.textContent = selection + '组 / ' + value + ' / 图例版本 ' + legend.version;
      report('已打开 ' + selection, { group: selection, calculation: calculation.version, legend: legend.version,
        value, elapsed: Math.round(performance.now() - started), state: 'ready' });
    } catch {
      if (seq !== openSeq) return;
      showRecovery(selection);
    }
  }

  button('open', '打开专用工具', open);
  button('change', '切换试验分组', () => { group = group === 'A' ? 'B' : 'A'; open(); });
  button('publish', '模拟发布', () => {
    phase = config.mode === 1 ? 'mixed' : config.mode === 2 ? 'partial' : 'ready';
    report('发布状态已切换', { phase });
  });
  report('概览 · ' + group + '组', { group, phase });
  if (url.searchParams.has('tool')) open();
}
