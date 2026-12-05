/** 安全 DOM 构造辅助：所有外部/计算文本走 textContent，不拼 innerHTML */
type ElProps<K extends keyof HTMLElementTagNameMap> = {
  [P in Exclude<keyof HTMLElementTagNameMap[K], 'style'>]?: HTMLElementTagNameMap[K][P];
} & {
  class?: string;
  style?: string;
};

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: ElProps<K> = {} as ElProps<K>,
  children: (Node | string)[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined) continue;
    if (key === 'class') {
      node.className = value as string;
    } else if (key === 'style') {
      node.setAttribute('style', value as string);
    } else if (key.startsWith('data-')) {
      node.setAttribute(key, String(value));
    } else {
      (node as Record<string, unknown>)[key] = value;
    }
  }
  for (const child of children) {
    node.append(child instanceof Node ? child : document.createTextNode(child));
  }
  return node;
}

export function clear(node: HTMLElement): void {
  node.replaceChildren();
}

export function badge(kind: 'good' | 'warning' | 'critical' | 'muted', icon: string, text: string): HTMLSpanElement {
  const iconNode = el('span', {}, [icon]);
  iconNode.setAttribute('aria-hidden', 'true');
  return el('span', { class: `badge badge-${kind}` }, [iconNode, text]);
}

export function fmtMs(frames: number, sampleRate: number): string {
  return `${((frames / sampleRate) * 1000).toFixed(1)} ms`;
}

export function fmtDb(value: number): string {
  return `${value >= 0 ? '+' : ''}${value.toFixed(1)} dB`;
}
