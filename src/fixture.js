export function fixture({ config, stage, query, button, report, metric }) {
  const bands = Array.from({ length: 46 }, (_, i) => config.unit + ' ' + String(i + 1).padStart(2, '0'));
  const count = 180000;
  let version = 0;
  let limit = 25;
  let range = 'A';

  function summarize(capture) {
    const rows = Array.from({ length: count }, (_, i) => {
      const band = (i * 61) % bands.length;
      const observed = ((i * 997) % 42001 - 21000) / 100;
      let raw = observed.toFixed(2);
      if (config.mode === 1 && i % 233 === 0) raw = '';
      if (config.mode === 4 && i === 90030) raw = '缺损';
      const index = config.mode === 2 && i >= 90000 ? i - 500 : i;
      return { id: index, band: bands[band], raw };
    });
    const filtered = rows.filter(row => capture.range === 'A' ? Number(row.raw) <= capture.limit : Number(row.raw) >= -capture.limit);
    const ordered = filtered.toSorted((a, b) => a.band.localeCompare(b.band, 'zh') || Number(a.raw) - Number(b.raw));
    const summary = new Map();
    for (const row of ordered) {
      const value = Number(row.raw);
      const previous = summary.get(row.band) ?? { sum: 0, samples: 0 };
      previous.sum += value;
      previous.samples++;
      summary.set(row.band, previous);
    }
    if (config.mode === 4 && rows.some(row => Number.isNaN(Number(row.raw)))) throw new Error('记录格式异常');
    return { summary, size: ordered.length, capture };
  }

  function run() {
    const capture = { range, limit, version: ++version };
    report('正在计算 ' + capture.range + ' · ' + capture.limit, { selected: capture.range, requested: capture.version, state: 'running' });
    setTimeout(() => {
      try {
        const result = metric('batch-compute', () => summarize(capture));
        const body = document.createElement('table');
        for (const [band, { sum, samples }] of result.summary) {
          const tr = body.insertRow();
          for (const value of [band, samples, (sum / samples).toFixed(2)]) tr.insertCell().textContent = value;
        }
        stage.replaceChildren(body);
        report(result.size + ' 条 · ' + capture.range + ' · 区间 ' + capture.limit, {
          selected: range, shown: capture.range, version: capture.version, state: 'ready', size: result.size,
        });
      } catch (error) {
        stage.textContent = '';
        report(error.message, { state: 'error', version: capture.version });
      }
    }, capture.version % 2 ? 250 : 15);
  }
  query.value = limit;
  query.addEventListener('input', () => { const n = Number(query.value); if (Number.isFinite(n)) limit = n; });
  button('run', '统计当前样本', run);
  button('change', '切换测组并统计', () => { range = range === 'A' ? 'B' : 'A'; run(); });
  report('等待统计 · ' + count + ' 条');
}
