export function fixture({ config, stage, query, button, report, metric }) {
  const bands = Array.from({ length: 46 }, (_, i) => config.unit + ' ' + String(i + 1).padStart(2, '0'));
  const bandOrder = bands.map((_, index) => index).sort((a, b) => bands[a].localeCompare(bands[b], 'zh'));
  const count = 180000;
  const slice = 10;

  let limit = 25;
  let range = 'A';
  let revision = 0;
  let rowBands = null;
  let rowValues = null;
  let rowsInvalid = false;
  let busy = false;

  // Give the event loop time for input and paint between slices. Each slice is
  // capped at a few milliseconds, so no single task grows into a long task.
  const channel = new MessageChannel();
  let resume = null;
  channel.port1.onmessage = () => {
    const done = resume;
    resume = null;
    if (done) done();
  };
  const yieldToMain = () => {
    if (typeof scheduler !== 'undefined' && typeof scheduler.yield === 'function') return scheduler.yield();
    return new Promise(resolve => {
      resume = resolve;
      channel.port2.postMessage(0);
    });
  };

  // Rows never change for a given mode, so build them once, in bounded slices.
  async function loadRows() {
    if (rowValues) return;
    const bandOf = new Uint8Array(count);
    const valueOf = new Float64Array(count);
    let invalid = false;
    let i = 0;
    while (i < count) {
      const begin = performance.now();
      do {
        const stop = Math.min(i + 512, count);
        for (; i < stop; i++) {
          const observed = ((i * 997) % 42001 - 21000) / 100;
          let raw = observed.toFixed(2);
          if (config.mode === 1 && i % 233 === 0) raw = '';
          if (config.mode === 4 && i === 90030) raw = '缺损';
          bandOf[i] = (i * 61) % bands.length;
          const value = Number(raw);
          if (Number.isNaN(value)) invalid = true;
          valueOf[i] = value;
        }
      } while (i < count && performance.now() - begin < slice);
      if (i < count) await yieldToMain();
    }
    rowBands = bandOf;
    rowValues = valueOf;
    // Blank strings parse to 0 and remain valid records; only mode 4's
    // non-numeric record is fatal, matching the original behaviour.
    rowsInvalid = config.mode === 4 && invalid;
  }

  // Keeps the original semantics: filter, then sum each band in ascending value
  // order, and expose bands in the same locale order as before. Work is split
  // across slices and abandoned as soon as the requested boundaries change.
  async function compute(target, current) {
    await loadRows();
    if (!current()) return null;
    const lower = target.range === 'A' ? -Infinity : -target.limit;
    const upper = target.range === 'A' ? target.limit : Infinity;
    const buckets = Array.from({ length: bands.length }, () => []);
    let i = 0;
    while (i < count) {
      const begin = performance.now();
      do {
        const stop = Math.min(i + 1024, count);
        for (; i < stop; i++) {
          const value = rowValues[i];
          if (value >= lower && value <= upper) buckets[rowBands[i]].push(value);
        }
      } while (i < count && performance.now() - begin < slice);
      if (i < count) {
        await yieldToMain();
        if (!current()) return null;
      }
    }
    const summary = new Map();
    let size = 0;
    let begin = performance.now();
    for (const b of bandOrder) {
      const bucket = buckets[b];
      if (bucket.length) {
        bucket.sort((a, c) => a - c);
        let sum = 0;
        for (let k = 0; k < bucket.length; k++) sum += bucket[k];
        summary.set(bands[b], { sum, samples: bucket.length });
        size += bucket.length;
      }
      if (performance.now() - begin >= slice) {
        await yieldToMain();
        if (!current()) return null;
        begin = performance.now();
      }
    }
    if (rowsInvalid) throw new Error('记录格式异常');
    return { summary, size, capture: target };
  }

  function render(result) {
    const capture = result.capture;
    const begin = performance.now();
    const body = document.createElement('table');
    for (const [band, { sum, samples }] of result.summary) {
      const tr = body.insertRow();
      for (const value of [band, samples, (sum / samples).toFixed(2)]) tr.insertCell().textContent = value;
    }
    stage.replaceChildren(body);
    performance.measure('batch-compute', { start: begin, end: performance.now() });
    report(result.size + ' 条 · ' + capture.range + ' · 区间 ' + capture.limit, {
      selected: capture.range, shown: capture.range, version: capture.revision, state: 'ready', size: result.size,
    });
  }

  function announce() {
    report('正在计算 ' + range + ' · ' + limit, { selected: range, requested: revision, state: 'running' });
  }

  // A single worker loop: a stale pass can never render, because it is dropped
  // at the next slice and a fresh pass picks up whatever is current.
  async function pump() {
    if (busy) return;
    busy = true;
    try {
      for (;;) {
        const target = { range, limit, revision };
        const current = () => revision === target.revision;
        let result;
        try {
          result = await compute(target, current);
        } catch (error) {
          if (!current()) continue;
          stage.textContent = '';
          report(error.message, { state: 'error', version: target.revision });
          return;
        }
        if (!result || !current()) continue;
        render(result);
        return;
      }
    } finally {
      busy = false;
    }
  }

  function request() {
    revision++;
    announce();
    void pump();
  }

  function readLimit() {
    if (query.value === '') return;
    const value = Number(query.value);
    if (Number.isFinite(value)) limit = value;
  }

  query.value = limit;
  query.addEventListener('input', () => {
    if (query.value === '') return;
    const value = Number(query.value);
    if (!Number.isFinite(value)) return;
    limit = value;
    request();
  });
  button('run', '统计当前样本', () => { readLimit(); request(); });
  button('change', '切换测组并统计', () => { readLimit(); range = range === 'A' ? 'B' : 'A'; request(); });
  report('等待统计 · ' + count + ' 条');
}
