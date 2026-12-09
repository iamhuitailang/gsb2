export function fixture({ config, stage, query, button, report, metric }) {
  const bands = Array.from({ length: 46 }, (_, i) => config.unit + ' ' + String(i + 1).padStart(2, '0'));
  const count = 180000;
  const CHUNK = 12000;
  const CHUNK_TABLE_ROWS = 23;
  // 每个分块在 3 倍 CPU 降速下也远低于 80ms 的主线程预算
  const YIELD_BUDGET_MS = 30;

  let version = 0;
  let limit = 25;
  let range = 'A';

  // ---- 原始记录解析：全部换算成百分之一精度的整数，杜绝浮点累加漂移 ----
  function parseHundredths(raw) {
    if (typeof raw !== 'string') return null;
    const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(raw.trim());
    if (!match) return null;
    const fraction = match[3] === undefined ? 0 : Number((match[3] + '00').slice(0, 2));
    const value = Number(match[2]) * 100 + fraction;
    if (!Number.isSafeInteger(value)) return null;
    return match[1] === '-' ? -value : value;
  }

  // 四舍五入到百分位（远离零方向），保留原始符号，避免 -0.00 之类的符号翻转
  function roundHundredths(quotient) {
    const rounded = Math.sign(quotient) * Math.round(Math.abs(quotient));
    return rounded === 0 ? 0 : rounded;
  }

  function formatHundredths(value) {
    const sign = value < 0 ? '-' : '';
    const abs = Math.abs(value);
    return sign + Math.floor(abs / 100) + '.' + String(abs % 100).padStart(2, '0');
  }

  // 单条记录的原始字符串，按既有样本规则生成（保持输入完全一致）
  function rawAt(i) {
    const observed = ((i * 997) % 42001 - 21000) / 100;
    let raw = observed.toFixed(2);
    if (config.mode === 1 && i % 233 === 0) raw = '';
    if (config.mode === 4 && i === 90030) raw = '缺损';
    return raw;
  }

  // 让出主线程，防止单任务超过 80ms
  const yieldToBrowser = () => new Promise(resolve => setTimeout(resolve, 0));

  // ---- 基础数据：只解析一次，后续统计全部复用，正常段永不丢重做 ----
  // 每个探针组保存按定点值排序的样本与前缀和，任意区间查询都是 O(log n)
  let basePromise = null;

  function prepareBase() {
    if (basePromise) return basePromise;
    basePromise = (async () => {
      const groups = new Map(bands.map(band => [band, { values: [], defects: [] }]));
      const defects = [];

      // 生成与解析合并到同一条分块流水线，避免先建 18 万个临时对象再二次遍历
      for (let start = 0; start < count; start += CHUNK) {
        const end = Math.min(start + CHUNK, count);
        metric('parse-chunk', () => {
          for (let i = start; i < end; i++) {
            const band = bands[(i * 61) % bands.length];
            const raw = rawAt(i);
            const value = parseHundredths(raw);
            const bucket = groups.get(band);
            if (value === null) {
              const id = config.mode === 2 && i >= 90000 ? i - 500 : i;
              const defect = { index: i, id, band, raw };
              bucket.defects.push(defect);
              defects.push(defect);
            } else {
              bucket.values.push(value);
            }
          }
        });
        await yieldToBrowser();
      }

      // 探针组间排序与前缀和：一组一个任务，互不影响、可增量出结果
      for (const band of bands) {
        const bucket = groups.get(band);
        metric('sort-prefix', () => {
          bucket.values.sort((a, b) => a - b);
          const prefix = new Int32Array(bucket.values.length + 1);
          for (let i = 0; i < bucket.values.length; i++) prefix[i + 1] = prefix[i] + bucket.values[i];
          bucket.prefix = prefix;
        });
        await yieldToBrowser();
      }
      return { groups, defects };
    })();
    return basePromise;
  }

  // ---- UI：结果表格按需创建、按探针组增量渲染，已完成部分在坏记录/新版本下保留 ----
  // 表格与异常面板推迟到首次统计时再构建，避免模块启动阶段产生长任务
  let table = null;
  let tableBody = null;
  let rowByBand = null;
  let defectPanel = null;
  let defectTitle = null;
  let defectList = null;
  let reprocessButton = null;

  async function ensureTable() {
    if (table) return;
    table = document.createElement('table');
    tableBody = document.createElement('tbody');
    table.append(tableBody);
    rowByBand = new Map();
    // 46 行分两批插入，单批 DOM 工作量在降速下也不会形成长任务
    for (let start = 0; start < bands.length; start += CHUNK_TABLE_ROWS) {
      const end = Math.min(start + CHUNK_TABLE_ROWS, bands.length);
      for (let i = start; i < end; i++) {
        const band = bands[i];
        const tr = tableBody.insertRow();
        tr.dataset.band = band;
        tr.insertCell().textContent = band;
        tr.insertCell(); // 样本数
        tr.insertCell(); // 均值
        rowByBand.set(band, tr);
      }
      await yieldToBrowser();
    }
  }

  async function ensureDefectPanel() {
    if (defectPanel) return;
    defectPanel = document.createElement('div');
    defectPanel.className = 'defects';
    defectPanel.hidden = true;
    defectPanel.style.cssText = 'margin:10px 0;padding:10px;border:1px solid #c38b53;border-radius:8px;background:#fdf6ee';
    defectTitle = document.createElement('strong');
    defectList = document.createElement('ul');
    defectList.style.cssText = 'margin:8px 0 0;padding-left:1.2em';
    reprocessButton = document.createElement('button');
    reprocessButton.type = 'button';
    reprocessButton.id = 'reprocess';
    reprocessButton.hidden = true;
    reprocessButton.addEventListener('click', reprocessAffected);
    defectPanel.append(defectTitle, defectList, reprocessButton);
    stage.before(defectPanel);
  }

  function renderRow(band, stats) {
    const tr = rowByBand.get(band);
    tr.cells[1].textContent = String(stats.samples);
    tr.cells[2].textContent = stats.samples ? formatHundredths(stats.meanHundredths) : '—';
  }

  // 区间查询：定点比较，临界值按原始精度纳入，符号不翻转
  function queryBand(bucket, capture) {
    const values = bucket.values;
    const { prefix } = bucket;
    let lo;
    let hi;
    if (capture.range === 'A') {
      // 区间 A：value <= limit，含恰好落在 +limit 的临界探针点
      let left = 0;
      let right = values.length;
      while (left < right) {
        const mid = (left + right) >> 1;
        if (values[mid] <= capture.limitHundredths) left = mid + 1;
        else right = mid;
      }
      lo = 0;
      hi = left;
    } else {
      // 区间 B：value >= -limit，含恰好落在 -limit 的临界探针点
      let left = 0;
      let right = values.length;
      while (left < right) {
        const mid = (left + right) >> 1;
        if (values[mid] < -capture.limitHundredths) left = mid + 1;
        else right = mid;
      }
      lo = left;
      hi = values.length;
    }
    const samples = hi - lo;
    const sum = prefix[hi] - prefix[lo];
    return { samples, sum, meanHundredths: samples ? roundHundredths(sum / samples) : 0 };
  }

  function renderDefectPanel(defects) {
    if (!defects.length) {
      defectPanel.hidden = true;
      defectList.replaceChildren();
      reprocessButton.hidden = true;
      return;
    }
    defectPanel.hidden = false;
    defectTitle.textContent = '检测到 ' + defects.length + ' 条异常记录，已从统计中排除，有效数据正常保留';
    defectList.replaceChildren(...defects.map(defect => {
      const li = document.createElement('li');
      li.textContent = '序号 ' + defect.index + '（' + defect.band + '，ID ' + defect.id + '）原始值「' + defect.raw + '」无法解析';
      return li;
    }));
    const affectedBands = [...new Set(defects.map(d => d.band))];
    const preview = affectedBands.slice(0, 3).join('、') + (affectedBands.length > 3 ? ' 等' : '');
    reprocessButton.hidden = false;
    reprocessButton.textContent = '仅重处理受影响探针组（' + affectedBands.length + ' 组：' + preview + '）';
  }

  async function run() {
    const capture = {
      range,
      limit,
      limitHundredths: Math.round(limit * 100),
      version: ++version,
    };
    report('正在计算 ' + capture.range + ' · ' + capture.limit, {
      selected: capture.range, requested: capture.version, state: 'running',
    });
    try {
      await ensureDefectPanel();
      await ensureTable();
      const base = await prepareBase();
      if (capture.version !== version) return; // 已有更新的统计请求
      stage.replaceChildren(table);
      renderDefectPanel(base.defects);

      let totalSize = 0;
      let sliceStart = performance.now();
      // 按探针组增量出结果：每组只查自己的排序数组，正常段不重复计算
      for (const band of bands) {
        const stats = metric('query-band', () => queryBand(base.groups.get(band), capture));
        totalSize += stats.samples;
        renderRow(band, stats);
        if (performance.now() - sliceStart > YIELD_BUDGET_MS) {
          await yieldToBrowser();
          if (capture.version !== version) return;
          sliceStart = performance.now();
        }
      }

      const defectNote = base.defects.length ? ' · 排除异常 ' + base.defects.length + ' 条' : '';
      report(totalSize + ' 条 · ' + capture.range + ' · 区间 ' + capture.limit + defectNote, {
        selected: range, shown: capture.range, version: capture.version,
        state: 'ready', size: totalSize, defects: base.defects.length,
      });
    } catch (error) {
      if (capture.version !== version) return;
      stage.textContent = '';
      report(error.message, { state: 'error', version: capture.version });
    }
  }

  // 重处理：基础统计已排除坏记录，只需在受影响探针组上重跑区间查询，其余探针组不触碰
  async function reprocessAffected() {
    const captureVersion = version;
    await ensureDefectPanel();
    await ensureTable();
    const base = await prepareBase();
    if (captureVersion !== version) return;
    const affected = new Set(base.defects.map(defect => defect.band));
    const capture = {
      range, limit, limitHundredths: Math.round(limit * 100), version,
    };
    for (const band of bands) {
      if (!affected.has(band)) continue;
      renderRow(band, metric('reprocess-band', () => queryBand(base.groups.get(band), capture)));
    }
    report('受影响探针组已重处理 · ' + capture.range + ' · 区间 ' + capture.limit, {
      selected: range, shown: capture.range, version, state: 'ready',
      defects: base.defects.length,
    });
  }

  query.value = limit;
  query.addEventListener('input', () => {
    const n = Number(query.value);
    if (Number.isFinite(n)) limit = n;
  });
  button('run', '统计当前样本', run);
  button('change', '切换测组并统计', () => { range = range === 'A' ? 'B' : 'A'; run(); });
  report('等待统计 · ' + count + ' 条');
}
