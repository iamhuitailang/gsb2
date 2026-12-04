/** 极简 DOM 辅助，保持无框架依赖 */
export function el(tag: string, className?: string): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

export function clear(node: HTMLElement): void {
  node.innerHTML = '';
}
