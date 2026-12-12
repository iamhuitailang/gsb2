import lookupData from './lookup-data.json' with { type: 'json' };

// 区域只由 K891-x- 三段式编号派生；K891.xxxxx 历史样本不属于任何卷宗。
export function areaOf(key) {
  if (key.startsWith('K891-1-')) return 'central';
  if (key.startsWith('K891-2-')) return 'north';
  if (key.startsWith('K891-3-')) return 'south';
  return null;
}

const normalize = value => value.normalize('NFKC').toLowerCase();

function buildIndex() {
  const count = lookupData.length;
  const labels = new Array(count);
  const keys = new Array(count);
  const labelOrder = new Array(count);
  const keyOrder = new Array(count);
  for (let i = 0; i < count; i++) {
    labels[i] = normalize(lookupData[i].label);
    keys[i] = normalize(lookupData[i].key);
    labelOrder[i] = i;
    keyOrder[i] = i;
  }
  // 稳定排序：归一化值相同时保留 lookupData 原始顺序，保证结果顺序稳定。
  labelOrder.sort((a, b) => (labels[a] < labels[b] ? -1 : labels[a] > labels[b] ? 1 : a - b));
  keyOrder.sort((a, b) => (keys[a] < keys[b] ? -1 : keys[a] > keys[b] ? 1 : a - b));
  return {
    labels,
    keys,
    labelOrder,
    keyOrder,
    sortedLabels: labelOrder.map(i => labels[i]),
    sortedKeys: keyOrder.map(i => keys[i]),
  };
}

let syncIndex;
let asyncIndex;
// 空闲期预热；交互到来时若未建好则 await，绝不阻塞首屏。
export function primeIndex() {
  asyncIndex ??= Promise.resolve().then(() => (syncIndex ??= buildIndex()));
  return asyncIndex;
}
function currentIndex() {
  return syncIndex ??= buildIndex();
}

function lowerBound(values, prefix) {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (values[mid] < prefix) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// 前缀上界：从下界起，找到第一个不以 prefix 开头的位置。
function upperBound(values, prefix, from) {
  let lo = from;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (values[mid].startsWith(prefix)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function prefixRange(values, prefix) {
  const start = lowerBound(values, prefix);
  return [start, upperBound(values, prefix, start)];
}

// 收集 label/key 两个前缀区间命中的原始下标，按 lookupData 原始顺序输出并去重。
function matchIndices(index, labelRange, keyRange) {
  const [la, lb] = labelRange;
  const [ka, kb] = keyRange;
  const positions = [];
  for (let i = la; i < lb; i++) positions.push(index.labelOrder[i]);
  for (let i = ka; i < kb; i++) positions.push(index.keyOrder[i]);
  positions.sort((a, b) => a - b);
  const unique = [];
  for (const position of positions) {
    if (unique[unique.length - 1] !== position) unique.push(position);
  }
  return unique;
}

function queryIndex(index, input) {
  const prefix = normalize(input);
  if (!prefix) return [];
  return matchIndices(
    index,
    prefixRange(index.sortedLabels, prefix),
    prefixRange(index.sortedKeys, prefix),
  ).map(i => lookupData[i].key);
}

// 保留同步全局接口：历史样本前缀查询仍可直接调用，首次调用惰性建索引。
export function lookupMatches(input) {
  return queryIndex(currentIndex(), input);
}

// 输入框等交互场景使用异步入口，配合 primeIndex 在空闲期建索引。
export async function lookupEntries(input) {
  await primeIndex();
  return queryIndex(syncIndex, input);
}

export async function searchInArea(input, area) {
  const matched = new Set(await lookupEntries(input));
  return lookupData.filter(row => matched.has(row.key) && areaOf(row.key) === area);
}

export { lookupData };
