// 字组切分:一个基本符号 + 随后的组合标记算一个编辑对象。
// 先用 Intl.Segmenter 按 grapheme 切(组合附加符号自动并入基本符号),
// 再把"尾随修饰符"(ʰ ʷ ː 等占位修饰字母)并回前一个字组,
// 这样 kʰ、iː 在移动/删除/选中时也保持为一个整体。

const TRAILING_MODIFIERS = new Set([
  'ʰ', 'ʷ', 'ʲ', 'ⁿ', '˞', // 占位修饰字母
  'ː', 'ˑ',                 // 长音/半长音
]);

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export function clustersOf(text) {
  if (!text) return [];
  const out = [];
  for (const { segment } of graphemeSegmenter.segment(text)) {
    if (out.length > 0 && TRAILING_MODIFIERS.has(segment)) {
      out[out.length - 1] += segment;
    } else {
      out.push(segment);
    }
  }
  return out;
}

// 每个字组的码元起始偏移,length = clusters.length + 1
export function clusterOffsets(clusters) {
  const offsets = [0];
  for (const c of clusters) offsets.push(offsets[offsets.length - 1] + c.length);
  return offsets;
}

export function isWhitespace(cluster) {
  return /^\s+$/.test(cluster);
}
