import { COUNT, orderedRows } from './data-model.js';
import { createChart } from './chart.js';

// 编排层只做轻量 DOM 与消息调度：180000 行的构建/统计全部在 Worker 里分片完成，
// 主线程没有任何超过 80ms 的统计任务；图表在计算期间仍可缩放与高亮。
export function fixture({ config, byId, controls, stage, query, button, report, metric }) {
  let limit = 25;
  let range = 'A';
  let version = 0;
  let dataset = null;
  let lastRows = null;
  let selectedBand = null;

  const unit = config.unit;

  // ---- 图表 DOM（图例、缩放控件与悬停探针）----
  const figure = document.createElement('figure');
  figure.innerHTML = `
    <figcaption>
      <span id="legend">
        <span style="color:#006c65">— 零线（有效零落点）</span>
        <span style="color:#c2700d">○ 缺测（未知值，不参与统计）</span>
        <span style="color:rgba(23,78,71,.6)">▏全部记录包络</span>
      </span>
    </figcaption>
    <div style="position:relative">
      <canvas id="trend" style="width:100%;height:300px;background:#fcfdfd;border:1px solid #d9e4e1;border-radius:6px"></canvas>
      <div id="tooltip" hidden style="position:absolute;pointer-events:none;background:#182b2a;color:#fff;padding:3px 8px;border-radius:5px;font:12px/1.4 system-ui,sans-serif;white-space:nowrap"></div>
    </div>
    <div class="toolbar" style="margin:8px 0 0">
      <button type="button" id="zoom-in">放大</button>
      <button type="button" id="zoom-out">缩小</button>
      <button type="button" id="zoom-reset">重置视图</button>
      <small id="view-hint">滚轮缩放 · 拖拽平移 · 单击记录高亮所属测组</small>
    </div>`;
  stage.before(figure);

  const chart = createChart(byId('trend'), byId('tooltip'), band => selectBand(band));
  byId('zoom-in').addEventListener('click', () => chart.zoomIn());
  byId('zoom-out').addEventListener('click', () => chart.zoomOut());
  byId('zoom-reset').addEventListener('click', () => chart.reset());

  // ---- 当前坡段面板：只展示高亮测组的统计，缺测与零值分开计数 ----
  const segment = document.createElement('section');
  segment.setAttribute('aria-label', '当前坡段统计');
  segment.style.marginBottom = '12px';
  segment.innerHTML = '<h2 style="margin:0 0 6px">当前坡段</h2><div id="segment-body"></div>';
  stage.before(segment);
  const segmentBody = byId('segment-body');

  const worker = new Worker(new URL('./stats.worker.js', import.meta.url), { type: 'module' });

  function selectBand(band) {
    selectedBand = band;
    chart.setSelected(band);
    renderSegment();
    // 与表格选中行同步
    if (lastRows) {
      stage.querySelectorAll('tr[aria-selected]').forEach(tr => tr.removeAttribute('aria-selected'));
      if (band !== null) {
        const row = stage.querySelector(`tr[data-band="${band}"]`);
        if (row) row.setAttribute('aria-selected', 'true');
      }
    }
  }

  function renderSegment() {
    if (!lastRows) {
      segmentBody.textContent = selectedBand === null
        ? '在图上单击一条记录可高亮其所属测组，统计仅覆盖该坡段。'
        : '等待首次统计结果。';
      return;
    }
    if (selectedBand === null) {
      segmentBody.textContent = '未高亮测组：单击图表中的记录以选中当前坡段。';
      return;
    }
    const row = lastRows.find(item => item.band === selectedBand);
    segmentBody.textContent = '';
    const dl = document.createElement('dl');
    dl.style.cssText = 'display:flex;gap:18px;flex-wrap:wrap;margin:0';
    const items = [
      ['测组', row.name],
      ['有效样本', String(row.samples)],
      ['其中有效零', String(row.zeros)],
      ['缺测（未知值）', String(row.missing)],
      ['均值', row.mean === null ? '—' : row.mean.toFixed(2)],
    ];
    for (const [label, value] of items) {
      const div = document.createElement('div');
      div.innerHTML = `<dt style="color:#49625d;font-size:.85rem">${label}</dt><dd style="margin:0;font-weight:600">${value}</dd>`;
      dl.append(div);
    }
    segmentBody.append(dl);
  }

  function renderTable(capture) {
    if (!lastRows) return;
    const totalSamples = lastRows.reduce((n, row) => n + row.samples, 0);
    const totalMissing = lastRows.reduce((n, row) => n + row.missing, 0);
    const totalZeros = lastRows.reduce((n, row) => n + row.zeros, 0);
    const body = metric('batch-render', () => {
      const table = document.createElement('table');
      const head = table.createTHead().insertRow();
      for (const cell of ['测组', '有效样本', '其中零值', '缺测', '均值']) {
        const th = document.createElement('th');
        th.textContent = cell;
        head.append(th);
      }
      const bodyRows = table.createTBody();
      for (const row of lastRows) {
        const tr = bodyRows.insertRow();
        tr.dataset.band = row.band;
        if (row.band === selectedBand) tr.setAttribute('aria-selected', 'true');
        for (const value of [
          row.name,
          row.samples,
          row.zeros,
          row.missing,
          row.mean === null ? '—' : row.mean.toFixed(2),
        ]) tr.insertCell().textContent = value;
        tr.addEventListener('click', () => selectBand(row.band));
      }
      return table;
    });
    stage.replaceChildren(body);
    report(totalSamples + ' 条有效记录 · ' + capture.range + ' · 区间 ' + capture.limit, {
      selected: range, shown: capture.range, version: capture.version,
      state: 'ready', size: totalSamples, missing: totalMissing, zeros: totalZeros,
    });
  }

  worker.onmessage = event => {
    const message = event.data;
    if (message.type === 'build-progress' || message.type === 'compute-progress') {
      const percent = Math.round((message.done / message.total) * 100);
      report((message.type === 'build-progress' ? '载入本批记录 ' : '统计当前坡段 ') + percent + '%', {
        state: 'running', progress: percent,
      });
      return;
    }
    if (message.type === 'dataset') {
      dataset = {
        value: message.value,
        bandOf: message.bandOf,
        missing: message.missing,
        rowId: message.rowId,
        bands: message.bands,
      };
      chart.setDataset(dataset);
      return;
    }
    // 结果只接受最新一次请求，旧版本的统计直接丢弃
    if (message.token !== version) return;
    if (message.type === 'error') {
      stage.textContent = '';
      report(message.message, { state: 'error', version });
      return;
    }
    if (message.type === 'result') {
      const capture = { range, limit, version };
      const stats = {
        sum: Float64Array.from(message.stats.sum),
        samples: Int32Array.from(message.stats.samples),
        zeros: Int32Array.from(message.stats.zeros),
        missingCount: Int32Array.from(message.stats.missingCount),
        size: message.stats.size,
      };
      lastRows = metric('batch-order', () => orderedRows(dataset, stats));
      renderTable(capture);
      renderSegment();
    }
  };

  function run() {
    const capture = { range, limit, version: ++version };
    report('正在计算 ' + capture.range + ' · ' + capture.limit, {
      selected: capture.range, requested: capture.version, state: 'running', progress: 0,
    });
    worker.postMessage({
      type: 'compute',
      token: capture.version,
      mode: config.mode,
      unit,
      range: capture.range,
      limit: capture.limit,
    });
  }

  query.value = limit;
  query.addEventListener('input', () => {
    const n = Number(query.value);
    if (Number.isFinite(n)) limit = n;
  });
  button('run', '统计当前样本', run);
  button('change', '切换测组并统计', () => { range = range === 'A' ? 'B' : 'A'; run(); });

  report('等待统计 · ' + COUNT + ' 条');
  // 首个可用统计：Worker 就绪即开始，180000 行分片处理保证 2 秒内出现结果。
  run();
}
