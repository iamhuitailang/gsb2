function quote(value) {
  const text = String(value);
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

const yieldToBrowser = () => new Promise(resolve => setTimeout(resolve, 0));

export function fixture({ config, stage, button, report }) {
  const size = 16000;
  // 每个宏任务处理的行数, 3 倍 CPU 降速下单任务仍远低于 80ms
  const chunkSize = 500;
  const row = (i, revision, area) => ({
    id: area + '-' + String(i + 1).padStart(5, '0'),
    label: config.mode === 4 && i % 19 === 0 ? config.unit + ', "甲"\n旧编号' : config.unit,
    value: (i * 13 + 19 * revision) / 100 - 80,
    revision,
  });
  let revision = 1;
  let area = 'A';
  let fileLabel;
  const textEncoder = new TextEncoder();
  const numberFormat = new Intl.NumberFormat('en-US', { useGrouping: false, minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const show = () => {
    stage.textContent = area + '组 · 修订 ' + revision + ' · ' + size + ' 条';
    report('待导出', { revision, area });
  };
  button('change', '切换范围与修订', () => { area = area === 'A' ? 'B' : 'A'; revision++; show(); });
  button('cancel', '取消导出', () => report('取消请求', { state: 'cancelled' }));

  // 分块生成 CSV: 每块独立编码后交给 Blob 合并, 避免巨型字符串 join 与长主线程任务。
  // 所有字段统一按 RFC 4180 转义, 逗号/双引号/换行不会切断记录。
  async function buildCsv(first, currentRevision, currentArea, onProgress) {
    const parts = [textEncoder.encode('id,label,value,revision\r\n')];
    let emitted = 0;
    for (let start = 0; start < size; start += chunkSize) {
      const end = Math.min(start + chunkSize, size);
      let text = '';
      for (let i = start; i < end; i++) {
        const item = i === 0 && config.mode === 0 ? first : row(i, currentRevision, currentArea);
        const fields = [item.id, quote(item.label), numberFormat.format(item.value), quote(item.revision)];
        text += fields.join(',') + '\r\n';
      }
      parts.push(textEncoder.encode(text));
      emitted = end;
      onProgress(emitted);
      await yieldToBrowser();
    }
    return { blob: new Blob(parts, { type: 'text/csv;charset=utf-8' }), emitted };
  }

  button('download', '下载核对表', () => {
    const first = row(0, revision, area);
    const currentArea = area;
    const currentRevision = revision;
    fileLabel = area + '-r' + revision + '.csv';
    // 下载开始时登记已核对计数, 完成后须与文件实际行数一致
    report('生成中', { state: 'running', revision: currentRevision, area: currentArea, count: size });
    const begin = performance.now();
    buildCsv(first, currentRevision, currentArea, emitted => {
      report('生成中', { state: 'running', revision: currentRevision, area: currentArea, count: emitted });
    }).then(({ blob, emitted }) => {
      performance.measure('export-compute', { start: begin, end: performance.now() });
      if (emitted !== size) throw new Error('导出计数不一致: ' + emitted + '/' + size);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileLabel;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      report('下载已生成', { state: 'done', revision: currentRevision, area: currentArea, count: emitted });
    });
  });
  show();
}
