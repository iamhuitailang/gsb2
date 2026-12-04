/** 极简 DOM 构造器，避免引入框架 */
type Attrs = {
  id?: string;
  class?: string;
  text?: string;
  html?: string;
  attrs?: Record<string, string | number | boolean>;
  style?: Partial<CSSStyleDeclaration>;
  on?: Record<string, EventListener>;
};

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  children: (Node | null | undefined | false)[] = [],
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (attrs.id) el.id = attrs.id;
  if (attrs.class) el.className = attrs.class;
  if (attrs.text !== undefined) el.textContent = attrs.text;
  if (attrs.html !== undefined) el.innerHTML = attrs.html;
  if (attrs.attrs) {
    for (const [k, v] of Object.entries(attrs.attrs)) el.setAttribute(k, String(v));
  }
  if (attrs.style) Object.assign(el.style, attrs.style);
  if (attrs.on) {
    for (const [event, handler] of Object.entries(attrs.on)) el.addEventListener(event, handler);
  }
  for (const child of children) {
    if (child) el.appendChild(child);
  }
  return el;
}

export function clear(el: HTMLElement): void {
  el.replaceChildren();
}
