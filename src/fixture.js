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
  let fileLabel;
  const textEncoder = new TextEncoder();
  const show = () => {
    stage.textContent = area + '组 · 修订 ' + revision + ' · ' + size + ' 条';
    report('待导出', { revision, area });
  };
  button('change', '切换范围与修订', () => { area = area === 'A' ? 'B' : 'A'; revision++; show(); });
  button('cancel', '取消导出', () => report('取消请求', { state: 'cancelled' }));
  button('download', '下载核对表', () => {
    const first = row(0, revision, area);
    fileLabel = area + '-r' + revision + '.csv';
    report('生成中', { state: 'running' });
    setTimeout(() => {
      const currentArea = area;
      const currentRevision = revision;
      const content = metric('export-compute', () => {
        const lines = ['id,label,value,revision'];
        for (let i = 0; i < size; i++) {
          const item = i === 0 && config.mode === 0 ? first : row(i, currentRevision, currentArea);
          const value = new Intl.NumberFormat('en-US', { useGrouping: false, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(item.value);
          const fields = [item.id, item.label, value, item.revision];
          lines.push((config.mode === 4 ? fields : fields.map(quote)).join(','));
        }
        return textEncoder.encode(lines.join('\r\n') + '\r\n');
      });
      const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = fileLabel;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      report('下载已生成', { state: 'done', revision: currentRevision, area: currentArea });
    }, 180);
  });
  show();
}
