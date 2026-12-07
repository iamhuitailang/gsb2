// 轻量 DOM/SVG 辅助。所有用户数据文本一律走 textContent，不拼 innerHTML。

const SVG_NS = 'http://www.w3.org/2000/svg';

export function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number> = {},
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

export function dom<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

export function clear(el: Element): void {
  el.replaceChildren();
}

export function fmt(n: number, digits = 2): string {
  const rounded = Math.abs(n) < 1e-10 ? 0 : n;
  if (digits <= 0) return rounded.toFixed(0);
  const [int, dec] = rounded.toFixed(digits).split('.');
  const trimmed = dec!.replace(/0+$/, '');
  return trimmed ? `${int}.${trimmed}` : int;
}

let tooltipEl: HTMLElement | null = null;

function getTooltip(): HTMLElement {
  if (!tooltipEl) {
    tooltipEl = document.getElementById('tooltip');
  }
  return tooltipEl!;
}

export interface TooltipRow {
  key: string;
  value: string;
}

export function showTooltip(title: string, rows: TooltipRow[], clientX: number, clientY: number): void {
  const tip = getTooltip();
  tip.hidden = false;
  tip.replaceChildren();
  const t = dom('div', 'tt-title', title);
  tip.append(t);
  for (const r of rows) {
    const row = dom('div', 'tt-row');
    row.append(dom('span', 'tt-key', r.key), dom('span', 'tt-val', r.value));
    tip.append(row);
  }
  const rect = tip.getBoundingClientRect();
  const x = Math.min(clientX + 14, window.innerWidth - rect.width - 12);
  const y = Math.min(clientY + 14, window.innerHeight - rect.height - 12);
  tip.style.left = `${Math.max(8, x)}px`;
  tip.style.top = `${Math.max(8, y)}px`;
}

export function hideTooltip(): void {
  const tip = getTooltip();
  if (tip) tip.hidden = true;
}
