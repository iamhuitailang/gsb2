/** SVG 构建小工具：用命名空间 DOM API 拼 SVG，保持强类型。 */
import { Pt } from '../geometry/primitives';

export const svgNS = 'http://www.w3.org/2000/svg';

export function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number | boolean | undefined> = {},
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(svgNS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined) continue;
    el.setAttribute(k, String(v));
  }
  return el;
}

export function pointsAttr(poly: Pt[]): string {
  return poly.map((p) => `${p.x},${p.y}`).join(' ');
}

export function clear(node: Element): void {
  while (node.firstChild) node.removeChild(node.firstChild);
}

/** 屏幕坐标 → SVG 视图坐标（考虑 viewBox 缩放）。 */
export function toSvgPoint(svg: SVGSVGElement, clientX: number, clientY: number): Pt {
  const ctm = svg.getScreenCTM();
  if (!ctm) return pt0(clientX, clientY);
  const p = new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse());
  return { x: p.x, y: p.y };
}

function pt0(x: number, y: number): Pt {
  return { x, y };
}
