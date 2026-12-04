// 必须在导入 app 之前装好 DOM 全局对象
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><html><body><div id="app"></div></body></html>', {
  pretendToBeVisual: true,
  url: 'http://localhost:5199/',
})

for (const key of ['window', 'document', 'CustomEvent', 'Node', 'SVGElement', 'DOMRect', 'getComputedStyle', 'MutationObserver'] as const) {
  ;(globalThis as Record<string, unknown>)[key] = dom.window[key as keyof typeof dom.window]
}
globalThis.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window)
globalThis.cancelAnimationFrame = dom.window.cancelAnimationFrame.bind(dom.window)
// jsdom 的布局全是 0，stub 成有宽度的值，验证覆盖层几何代码路径不崩
dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
  const idx = Number((this as HTMLElement).dataset?.idx ?? 0)
  return new dom.window.DOMRect(10 + idx * 42, 8, 38, 22)
}
;(globalThis as { window: typeof dom.window }).window.alert = (): void => {}
;(globalThis as { alert: typeof window.alert }).alert = dom.window.alert

export { dom }
