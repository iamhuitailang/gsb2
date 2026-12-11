function quote(value) {
  const text = String(value);
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

export function fixture({ config, stage, button, report, metric }) {
  const size = 16000;
  const row = (i, revision, area) => ({
    id: area + '-' + String(i + 1).padStart(5, '0'),
    label: config.mode === 4 && i % 19 === 0 ? config.unit + ', "甲"\n旧编号' : config.unit,
    value: (i * 13 + 19 * revision) / 100 - 80,
    revision,
  });
  let revision = 1;
  let area = 'A';
  const textEncoder = new TextEncoder();
  const show = () => {
    stage.textContent = area + '组 · 修订 ' + revision + ' · ' + size + ' 条';
    report('待导出', { revision, area });
  };
  button('change', '切换范围与修订', () => { area = area === 'A' ? 'B' : 'A'; revision++; show(); });

  // 每轮导出是一个独立 job：取消或发起新导出都会使旧 job 失效，
  // 失效的 job 不再更新进度，也不会产生下载。
  let currentJob = null;
  const isStale = job => job.cancelled || job !== currentJob;

  button('cancel', '取消导出', () => {
    const job = currentJob;
    if (job && !job.done) {
      job.cancelled = true;
      report('已取消', { state: 'cancelled', revision: job.revision, area: job.area });
    } else {
      report('取消请求', { state: 'cancelled' });
    }
  });

  button('download', '下载核对表', () => {
    const job = { area, revision, cancelled: false, done: false };
    currentJob = job;
    report('生成中 0%', { state: 'running', progress: 0, revision: job.revision, area: job.area });
    runExport(job);
  });

  async function runExport(job) {
    const fileLabel = job.area + '-r' + job.revision + '.csv';
    const formatter = new Intl.NumberFormat('en-US', { useGrouping: false, minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const lines = ['id,label,value,revision'];
    const chunk = 2000;
    for (let start = 0; start < size; start += chunk) {
      if (isStale(job)) return;
      metric('export-compute', () => {
        const end = Math.min(start + chunk, size);
        for (let i = start; i < end; i++) {
          const item = row(i, job.revision, job.area);
          const fields = [item.id, item.label, formatter.format(item.value), item.revision];
          lines.push((config.mode === 4 ? fields : fields.map(quote)).join(','));
        }
      });
      if (isStale(job)) return;
      const progress = Math.round((Math.min(start + chunk, size) / size) * 100);
      if (progress < 100) {
        report('生成中 ' + progress + '%', { state: 'running', progress, revision: job.revision, area: job.area });
        await new Promise(resolve => setTimeout(resolve, 0));
      }
    }
    if (isStale(job)) return;
    job.done = true;
    const content = textEncoder.encode(lines.join('\r\n') + '\r\n');
    const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = fileLabel;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    report('下载已生成', { state: 'done', progress: 100, revision: job.revision, area: job.area });
  }
  show();
}
