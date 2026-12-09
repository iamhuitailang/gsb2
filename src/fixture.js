export function fixture({ config, stage, query, button, report, metric }) {
  const url = new URL(location.href);
  let phase = url.searchParams.get('phase') ?? 'old';
  let group = url.searchParams.get('group') ?? 'A';
  const shell = Number(url.searchParams.get('shell') ?? (config.mode === 2 ? 2 : 1));
  query.value = url.searchParams.get('value') ?? '17';
  const partUrl = (part, version, currentPhase) =>
    '/api/module.mjs?part=' + part + '&version=' + version + '&phase=' + currentPhase
      + '&read=' + crypto.randomUUID();

  async function open() {
    const selection = group;
    const currentPhase = phase;
    report('读取中 · ' + selection, { state: 'loading' });
    try {
      const started = performance.now();
      const calculation = await import(partUrl('calculation', shell, currentPhase));
      const legendVersion = config.mode === 1 && currentPhase === 'mixed' ? 2 : shell;
      const legend = await import(partUrl('legend', legendVersion, currentPhase));
      const raw = Number(query.value.replace(/[^\d.-]/g, '')) || 0;
      const value = metric('calculation', () => raw * calculation.factor);
      stage.textContent = selection + '组 / ' + value + ' / 图例版本 ' + legend.version;
      report('已打开 ' + selection, { group: selection, calculation: calculation.version, legend: legend.version,
        value, elapsed: Math.round(performance.now() - started), state: 'ready' });
    } catch {
      stage.textContent = '专用功能暂不可用';
      report('读取失败 · ' + selection, { state: 'error' });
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
