function quote(value) {
  const text = String(value);
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

// 每片计算的墙上时间预算。3 倍 CPU 降速时浏览器的 Long Task 仍按墙上时间
// 统计，22ms 预算即使降速判定偏保守也远低于 80ms 上限。
const CHUNK_BUDGET_MS = 22;
const MIN_CHUNK_ROWS = 64;

// 宏任务让出：比 setTimeout 稳定，嵌套层级加深后也不被钳制到 4ms。
const yieldToBrowser = (() => {
  const channel = new MessageChannel();
  const jobs = [];
  channel.port1.onmessage = () => jobs.shift()();
  return () => new Promise(resolve => {
    jobs.push(resolve);
    channel.port2.postMessage(null);
  });
})();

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
  const numberFormat = new Intl.NumberFormat('en-US', { useGrouping: false, minimumFractionDigits: 2, maximumFractionDigits: 2 });
  // 在途导出任务：各自持有独立状态，互不覆盖，允许重叠生成。
  const activeJobs = new Set();

  const show = () => {
    stage.textContent = area + '组 · 修订 ' + revision + ' · ' + size + ' 条';
    report('待导出', { revision, area });
  };

  button('change', '切换范围与修订', () => { area = area === 'A' ? 'B' : 'A'; revision++; show(); });

  button('cancel', '取消导出', () => {
    for (const job of activeJobs) job.cancelled = true;
    report('取消请求', { state: 'cancelled' });
  });

  // 单次导出：所有批次参数在点击瞬间快照到局部变量，之后页面再切换范围
  // 或发起新的导出都不会影响本任务的文件名、允许值、顺序与行数。
  async function runExport(jobRevision, jobArea) {
    const fileLabel = jobArea + '-r' + jobRevision + '.csv';
    const first = row(0, jobRevision, jobArea);
    const job = { cancelled: false };
    activeJobs.add(job);
    report('生成中', { state: 'running' });
    try {
      const chunks = ['id,label,value,revision'];
      let index = 0;
      let chunkRows = 1000;
      while (index < size) {
        if (job.cancelled) return;
        const begin = performance.now();
        const limit = Math.min(index + chunkRows, size);
        const lines = metric('export-compute', () => {
          const part = [];
          for (let i = index; i < limit; i++) {
            const item = i === 0 && config.mode === 0 ? first : row(i, jobRevision, jobArea);
            const value = numberFormat.format(item.value);
            const fields = [item.id, item.label, value, item.revision];
            part.push((config.mode === 4 ? fields : fields.map(quote)).join(','));
          }
          return part;
        });
        chunks.push(lines.join('\r\n'));
        index = limit;
        // 按本片实测耗时自适应下一片行数，CPU 降速时自动缩小。
        const elapsed = performance.now() - begin;
        if (elapsed > 0) {
          const adjusted = Math.floor(chunkRows * (CHUNK_BUDGET_MS / elapsed));
          chunkRows = Math.max(MIN_CHUNK_ROWS, Math.min(size, adjusted));
        }
        if (index < size) await yieldToBrowser();
      }
      if (job.cancelled) return;
      const content = textEncoder.encode(chunks.join('\r\n') + '\r\n');
      const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = fileLabel;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      report('下载已生成', { state: 'done', revision: jobRevision, area: jobArea });
    } finally {
      activeJobs.delete(job);
    }
  }

  button('download', '下载核对表', () => {
    // 点击瞬间快照，任务内部不再读取共享的 area/revision/fileLabel。
    runExport(revision, area);
  });

  show();
}
