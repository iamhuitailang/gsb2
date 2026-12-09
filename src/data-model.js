// 升温坡段数据模型：180000 条生产记录，按 46 个测组（band）循环分布。
// 未知值（缺测，raw 为空）与有效零是两类记录，分别用独立的类型化数组保存，
// 统计时缺测行既不进入过滤也不进入均值，只计入 missing 计数；零值是合法采样。

export const COUNT = 180000;
export const BAND_COUNT = 46;
// 单片工作量：3 倍 CPU 降速下单次主线程/Worker 切片远低于 80ms。
export const CHUNK = 12000;

export function bandNames(unit) {
  return Array.from({ length: BAND_COUNT }, (_, i) => unit + ' ' + String(i + 1).padStart(2, '0'));
}

// 与夹具输入完全一致的确定性记录生成，结果落在类型化数组里，避免逐行对象与字符串开销。
// onProgress(done) 每处理 CHUNK 行被 await 一次，调用方借此让出事件循环、保持可响应。
export async function buildDataset(mode, unit, onProgress = async () => {}) {
  const value = new Float64Array(COUNT);   // 有效数值（含有效零）
  const bandOf = new Uint8Array(COUNT);    // 所属测组 0..45
  const missing = new Uint8Array(COUNT);   // 1 = 缺测（未知值）
  const rowId = new Int32Array(COUNT);

  for (let start = 0; start < COUNT; start += CHUNK) {
    const end = Math.min(start + CHUNK, COUNT);
    for (let i = start; i < end; i++) {
      const band = (i * 61) % BAND_COUNT;
      const observed = ((i * 997) % 42001 - 21000) / 100;
      let isMissing = false;
      if (mode === 1 && i % 233 === 0) isMissing = true;
      if (mode === 4 && i === 90030) isMissing = true;
      const id = mode === 2 && i >= 90000 ? i - 500 : i;
      bandOf[i] = band;
      missing[i] = isMissing ? 1 : 0;
      value[i] = observed;
      rowId[i] = id;
    }
    await onProgress(end);
  }
  return { value, bandOf, missing, rowId, bands: bandNames(unit) };
}

// 单次遍历完成当前坡段（range/limit）的过滤与按测组累计。
// 返回每个测组的有效样本数、零值数、缺测数与总和——缺测行被排除在 samples/mean 之外。
export async function summarize(dataset, range, limit, onProgress = async () => {}) {
  const { value, bandOf, missing } = dataset;
  const sum = new Float64Array(BAND_COUNT);
  const samples = new Int32Array(BAND_COUNT);
  const zeros = new Int32Array(BAND_COUNT);
  const missingCount = new Int32Array(BAND_COUNT);
  let size = 0;

  for (let start = 0; start < COUNT; start += CHUNK) {
    const end = Math.min(start + CHUNK, COUNT);
    for (let i = start; i < end; i++) {
      const band = bandOf[i];
      if (missing[i]) {
        missingCount[band]++;
        continue;
      }
      const v = value[i];
      if (v === 0) zeros[band]++;
      const inside = range === 'A' ? v <= limit : v >= -limit;
      if (!inside) continue;
      sum[band] += v;
      samples[band]++;
      size++;
    }
    await onProgress(end);
  }
  return { sum, samples, zeros, missingCount, size };
}

// 按测组名（中文）与均值排序，返回供表格直接消费的普通数组。
export function orderedRows(dataset, stats) {
  const { bands } = dataset;
  const collator = new Intl.Collator('zh');
  return bands
    .map((name, band) => ({
      band,
      name,
      samples: stats.samples[band],
      zeros: stats.zeros[band],
      missing: stats.missingCount[band],
      mean: stats.samples[band] ? stats.sum[band] / stats.samples[band] : null,
    }))
    .toSorted((a, b) => collator.compare(a.name, b.name) || (a.mean ?? 0) - (b.mean ?? 0));
}

// 图表探针：读取单条记录（缺测/零值在这里被显式区分）。
export function probe(dataset, index) {
  if (index < 0 || index >= COUNT) return null;
  const isMissing = dataset.missing[index] === 1;
  return {
    index,
    id: dataset.rowId[index],
    band: dataset.bandOf[index],
    bandName: dataset.bands[dataset.bandOf[index]],
    missing: isMissing,
    value: isMissing ? null : dataset.value[index],
  };
}
