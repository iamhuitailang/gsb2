function quote(value) {
  const text = String(value);
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') : text;
}

// 让出主线程: MessageChannel 宏任务不受 setTimeout 嵌套 4ms 钳制,
// 点击/标记等输入事件可在任意两个分片之间插入处理。
function yieldToBrowser() {
  return new Promise(resolve => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
}

export function fixture({ config, stage, button, report }) {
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
  // 格式选项恒定, 复用同一个格式化器, 避免每行重复构造。
  const valueFormatter = new Intl.NumberFormat('en-US', {
    useGrouping: false, minimumFractionDigits: 2, maximumFractionDigits: 2,
  });
  // 每批行数: 3 倍 CPU 降速下单批同步耗时约数毫秒, 远低于 80ms 预算。
  const batchSize = 500;
  // 每次导出一个令牌; 取消或新导出会令在途令牌失效, 旧循环在下个分片边界退出。
  let exportId = 0;

  const show = () => {
    stage.textContent = area + '组 · 修订 ' + revision + ' · ' + size + ' 条';
    report('待导出', { revision, area });
  };

  button('change', '切换范围与修订', () => { area = area === 'A' ? 'B' : 'A'; revision++; show(); });
  button('cancel', '取消导出', () => {
    exportId++;
    report('取消请求', { state: 'cancelled' });
  });

  button('download', '下载核对表', () => {
    // 启动下载时可见的修订/范围即为本次导出的唯一数据源, 整个异步生成期间不再读外部状态。
    const targetRevision = revision;
    const targetArea = area;
    const targetLabel = targetArea + '-r' + targetRevision + '.csv';
    const runId = ++exportId;
    report('生成中', { state: 'running' });

    setTimeout(() => {
      const begin = performance.now();
      const parts = [textEncoder.encode('id,label,value,revision\r\n')];
      const generate = async () => {
        for (let start = 0; start < size; start += batchSize) {
          // 分片边界检查取消/被新导出取代, 保证响应延迟只隔一个批次。
          if (runId !== exportId) throw new Error('export-superseded');
          const lines = [];
          const end = Math.min(start + batchSize, size);
          for (let i = start; i < end; i++) {
            const item = row(i, targetRevision, targetArea);
            const value = valueFormatter.format(item.value);
            const fields = [item.id, item.label, value, item.revision];
            lines.push((config.mode === 4 ? fields : fields.map(quote)).join(','));
          }
          parts.push(textEncoder.encode(lines.join('\r\n') + '\r\n'));
          await yieldToBrowser();
        }
      };

      generate()
        .then(() => {
          // 最后一个分片让出与组装之间仍可能发生取消, 组装前再核一次令牌。
          if (runId !== exportId) return;
          performance.measure('export-compute', { start: begin, end: performance.now() });
          const url = URL.createObjectURL(new Blob(parts, { type: 'text/csv;charset=utf-8' }));
          const link = document.createElement('a');
          link.href = url;
          link.download = targetLabel;
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 1500);
          report('下载已生成', { state: 'done', revision: targetRevision, area: targetArea });
        })
        .catch(error => {
          if (error?.message !== 'export-superseded') throw error;
        });
    }, 180);
  });

  show();
}
