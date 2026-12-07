/** 极简 SVG 构建辅助，保持无依赖 */
export function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number | undefined> = {},
  children: (SVGElement | string)[] = [],
): SVGElementTagNameMap[K] {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined) continue;
    el.setAttribute(k, String(v));
  }
  for (const c of children) {
    el.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return el;
}

/** 绳号 -> 稳定配色（两张视图同一编号同色；停用绳统一灰） */
const PALETTE = [
  '#2563eb', '#dc2626', '#059669', '#d97706', '#7c3aed', '#0891b2',
  '#be185d', '#65a30d', '#ea580c', '#4f46e5',
];
export function stringColor(number: number, active: boolean): string {
  return active ? PALETTE[(number - 1) % PALETTE.length]! : '#9ca3af';
}
