// 回零分段的纯逻辑：不依赖 DOM，小样与整批共用同一条路径，Node 下可直接单测。
// 约定：
//   - 值为 zeroToken 的样品是人工回零标记，它结束当前段并开启新段，本身不计入
//     任何一段的样品；
//   - 没有回零标记的负向波动仍留在当前段；
//   - 每段累计值按带符号原值相加，不做绝对值/归零处理；
//   - 非有限值（如 null 缺测）不计入累计，但保留在序列里占用样品序号；
//   - 每段记录首/末有效样品的序号与数值，供逐段核对。
export function buildPlan(values, zeroToken = 'zero') {
  const items = [];
  const rows = [];
  let segment = 1;
  let current = { segment, count: 0, sum: 0, first: null, last: null };
  let validTotal = 0;
  let invalidTotal = 0;
  let zeros = 0;

  values.forEach((sample, index) => {
    const id = index + 1;
    if (sample === zeroToken) {
      items.push(current);
      rows.push({ id, kind: 'zero', nextSegment: segment + 1 });
      segment += 1;
      current = { segment, count: 0, sum: 0, first: null, last: null };
      zeros += 1;
      return;
    }
    const valid = Number.isFinite(sample);
    const desc = { id, kind: 'data', segment, valid, value: sample, first: false, last: false };
    if (valid) {
      current.count += 1;
      current.sum += sample;
      if (current.first === null) {
        current.first = { id, value: sample };
        desc.first = true;
      }
      current.last = { id, value: sample };
      validTotal += 1;
    } else {
      invalidTotal += 1;
    }
    rows.push(desc);
  });
  items.push(current);

  // 把每段首/末样品回写到行描述，便于界面逐段核对。
  for (const desc of rows) {
    if (desc.kind !== 'data' || !desc.valid) continue;
    const item = items[desc.segment - 1];
    if (item.first && desc.id === item.first.id) desc.first = true;
    if (item.last && desc.id === item.last.id) desc.last = true;
  }

  const result = {
    segments: items.length,
    count: validTotal,
    invalid: invalidTotal,
    zeros,
    sum: items.reduce((total, item) => total + item.sum, 0),
    items,
  };
  return { result, rows };
}
