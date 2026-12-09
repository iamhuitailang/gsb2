export function fixture({ config, stage, query, button, report, metric }) {
  const url = new URL(location.href);
  let phase = url.searchParams.get('phase') ?? 'old';
  let group = url.searchParams.get('group') ?? 'A';
  const shell = Number(url.searchParams.get('shell') ?? (config.mode === 2 ? 2 : 1));
  query.value = url.searchParams.get('value') ?? '17';
  const partUrl = (part, version) =>
    '/api/module.mjs?part=' + part + '&version=' + version + '&phase=' + phase;

  // 已加载模块与在途/失败请求按 部件+版本 去重, 同一资源全页面生命周期最多请求一次
  const moduleCache = new Map();
  const failed = new Set();
  const inflight = new Map();
  function loadModule(part, version) {
    const key = part + '@' + version;
    const cached = moduleCache.get(key);
    if (cached) return Promise.resolve(cached);
    // 失败也缓存: 已证明不可用的版本不再重复请求, 避免二次打开重打 404
    if (failed.has(key)) return Promise.reject(new Error(key + ' unavailable'));
    const pending = inflight.get(key);
    if (pending) return pending;
    const promise = import(partUrl(part, version))
      .then(mod => { moduleCache.set(key, mod); inflight.delete(key); return mod; })
      .catch(err => { inflight.delete(key); failed.add(key); throw err; });
    inflight.set(key, promise);
    return promise;
  }

  // 发布清单按发布相位缓存: 概览期不请求, 每次发布后首次打开最多请求一次
  let deployment = null;
  let deploymentPhase = null;
  let deploymentPromise = null;
  function fetchDeployment() {
    if (deploymentPromise && deploymentPhase === phase) return deploymentPromise;
    deploymentPhase = phase;
    deploymentPromise = fetch('/api/deployment?phase=' + phase)
      .then(res => {
        if (!res.ok) throw new Error('deployment ' + res.status);
        return res.json();
      })
      .then(data => { deployment = data; return data; })
      .catch(err => { deploymentPromise = null; throw err; });
    return deploymentPromise;
  }

  // 旧标签优先沿用发布前版本, 其次当前版本, 最后其余可用版本; 全部去重。
  // 清单可用时只请求清单内版本, 避免对已下线版本打出 404; 清单不可达才退化为探测。
  function versionCandidates(manifest) {
    const ordered = [];
    const push = v => { v = Number(v); if (Number.isInteger(v) && v > 0 && !ordered.includes(v)) ordered.push(v); };
    const available = manifest?.available?.length ? manifest.available.map(Number) : null;
    if (available) {
      if (available.includes(shell)) push(shell);
      if (manifest.current) push(manifest.current);
      for (const v of available) push(v);
    } else {
      push(shell);
      push(1);
      push(2);
    }
    return ordered;
  }

  let openToken = 0;
  let opening = null;
  const retry = button('retry', '重试连接', () => open({ retry: true }));
  retry.hidden = true;

  async function open(options = {}) {
    // 并发触发(切换分组/重试)共享同一次加载, 避免重复请求与结果竞争
    if (opening) return opening;
    if (options.retry) {
      // 故障恢复重试: 清空失败记录与清单缓存, 重新探测可用版本(成功的模块仍走缓存)
      failed.clear();
      deployment = null;
      deploymentPromise = null;
    }
    const token = ++openToken;
    const selection = group;
    report('读取中 · ' + selection);
    opening = (async () => {
      try {
        const started = performance.now();
        let manifest = null;
        try {
          manifest = await fetchDeployment();
        } catch {
          // 清单不可用时退化为版本探测, 仍保证旧标签版本优先
        }
        let lastError = null;
        for (const version of versionCandidates(manifest)) {
          try {
            // 计算与图例必须使用同一版本, 并行加载消除请求瀑布
            const [calculation, legend] = await Promise.all([
              loadModule('calculation', version),
              loadModule('legend', version),
            ]);
            if (token !== openToken) return null;
            retry.hidden = true;
            const raw = Number(query.value.replace(/[^\d.-]/g, '')) || 0;
            const value = metric('calculation', () => raw * calculation.factor);
            stage.textContent = selection + '组 / ' + value + ' / 图例版本 ' + legend.version;
            report('已打开 ' + selection, { group: selection, calculation: calculation.version,
              legend: legend.version, value, elapsed: Math.round(performance.now() - started),
              state: 'ready' });
            return { ok: true };
          } catch (err) {
            lastError = err;
          }
        }
        throw lastError ?? new Error('no available version');
      } catch {
        if (token !== openToken) return null;
        // 恢复状态: 不清空输入与分组, 提供可继续操作的重试入口
        stage.textContent = '专用功能暂时不可用, 输入已保留, 可重试恢复';
        report('等待恢复 · ' + selection, { group: selection, state: 'recovering' });
        retry.hidden = false;
        return { ok: false };
      } finally {
        opening = null;
      }
    })();
    return opening;
  }

  button('open', '打开专用工具', open);
  button('change', '切换试验分组', () => { group = group === 'A' ? 'B' : 'A'; open(); });
  button('publish', '模拟发布', () => {
    phase = config.mode === 1 ? 'mixed' : config.mode === 2 ? 'partial' : 'ready';
    deployment = null;
    deploymentPromise = null;
    retry.hidden = true;
    report('发布状态已切换', { phase });
  });
  report('概览 · ' + group + '组', { group, phase });
  if (url.searchParams.has('tool')) open();
}
