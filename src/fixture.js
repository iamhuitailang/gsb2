export function fixture({ config, stage, query, button, report }) {
  const byId = id => document.getElementById(id);
  const bands = Array.from({ length: 46 }, (_, i) => config.unit + ' ' + String(i + 1).padStart(2, '0'));
  const count = 180000;
  // 单片计算的时间预算（毫秒）。3 倍 CPU 降速下单片约为预算的 3 倍，
  // 18ms 预算在降速下仍明显低于 80ms 的主线程任务上限。
  const SLICE_BUDGET_MS = 18;
  let token = 0;
  let limit = 25;
  let range = 'A';

  // 用 MessageChannel 产生宏任务让出点：比 setTimeout 更及时，且不与渲染帧绑定。
  let scheduler = null;
  function yieldToMain() {
    if (!scheduler) {
      scheduler = new MessageChannel();
      const pending = [];
      scheduler.port1.onmessage = () => pending.shift()();
      scheduler = {
        port: scheduler.port2,
        enqueue: () => new Promise(resolve => {
          pending.push(resolve);
          scheduler.port.postMessage(null);
        }),
      };
    }
    return scheduler.enqueue();
  }

  // 分块扫描样本，按当前测组的边界筛选并直接聚合到各筛孔桶。
  // 边界使用 <= / >=，恰好等于边界值的记录同样计入；NaN 不满足任一比较，自然被排除。
  async function summarize(capture, onProgress) {
    const buckets = Array.from({ length: bands.length }, () => ({ sum: 0, samples: 0 }));
    let size = 0;
    let hasInvalid = false;
    let sliceStart = performance.now();
    for (let i = 0; i < count; i++) {
      const band = (i * 61) % bands.length;
      const observed = ((i * 997) % 42001 - 21000) / 100;
      let raw = observed.toFixed(2);
      if (config.mode === 1 && i % 233 === 0) raw = '';
      if (config.mode === 4 && i === 90030) raw = '缺损';
      const value = Number(raw);
      if (Number.isNaN(value)) hasInvalid = true;
      if (capture.range === 'A' ? value <= capture.limit : value >= -capture.limit) {
        const bucket = buckets[band];
        bucket.sum += value;
        bucket.samples++;
        size++;
      }
      const lastOfSlice = (i + 1) % 4096 === 0 || i + 1 === count;
      if (lastOfSlice) {
        onProgress(i + 1);
        if (performance.now() - sliceStart >= SLICE_BUDGET_MS) {
          await yieldToMain();
          // 让出期间用户可能已切换测组：令牌失效则立即停工，旧结果不得继续计算或写回。
          if (capture.token !== token) return null;
          sliceStart = performance.now();
        }
      }
    }
    if (config.mode === 4 && hasInvalid) throw new Error('记录格式异常');
    const summary = new Map();
    buckets.forEach((bucket, index) => {
      if (bucket.samples > 0) summary.set(bands[index], bucket);
    });
    return { summary, size, capture };
  }

  function render(result) {
    const body = document.createElement('table');
    for (const [band, { sum, samples }] of result.summary) {
      const tr = body.insertRow();
      for (const value of [band, samples, (sum / samples).toFixed(2)]) tr.insertCell().textContent = value;
    }
    stage.replaceChildren(body);
  }

  async function run() {
    const capture = { range, limit, token: ++token };
    const progress = byId('progress');
    const progressText = byId('progress-text');
    progress.value = 0;
    progress.max = count;
    report('正在计算 ' + capture.range + ' · ' + capture.limit, {
      selected: capture.range, requested: capture.token, state: 'running', progress: 0,
    });
    progressText.textContent = '已处理 0 / ' + count + ' 条（0%）· 边界 ' + capture.range + ' · ' + capture.limit;

    const begin = performance.now();
    try {
      // 首个让出点保证“正在计算”状态先上屏，避免点击瞬间的输入反馈被吞掉。
      await yieldToMain();
      if (capture.token !== token) return;
      const result = await summarize(capture, processed => {
        if (capture.token !== token) return;
        const percent = Math.floor((processed / count) * 100);
        progress.value = processed;
        progressText.textContent = '已处理 ' + processed + ' / ' + count + ' 条（' + percent + '%）· 边界 '
          + capture.range + ' · ' + capture.limit;
        report('正在计算 ' + capture.range + ' · ' + capture.limit, {
          selected: capture.range, requested: capture.token, state: 'running', progress: percent,
        });
      });
      if (result === null || capture.token !== token) return; // 已被新运行取代，旧结果不写回
      performance.measure('batch-compute', { start: begin, end: performance.now() });
      render(result);
      progress.value = count;
      progressText.textContent = '已处理 ' + count + ' / ' + count + ' 条（100%）· 边界 '
        + capture.range + ' · ' + capture.limit;
      report(result.size + ' 条 · ' + capture.range + ' · 区间 ' + capture.limit, {
        selected: range, shown: capture.range, version: capture.token, state: 'ready',
        size: result.size, progress: 100,
      });
    } catch (error) {
      if (capture.token !== token) return;
      stage.textContent = '';
      progressText.textContent = '计算失败 · 已处理 ' + count + ' / ' + count + ' 条';
      report(error.message, { state: 'error', version: capture.token });
    }
  }

  query.value = limit;
  query.addEventListener('input', () => { const n = Number(query.value); if (Number.isFinite(n)) limit = n; });
  button('run', '统计当前样本', run);
  button('change', '切换测组并统计', () => { range = range === 'A' ? 'B' : 'A'; run(); });
  report('等待统计 · ' + count + ' 条');
}
