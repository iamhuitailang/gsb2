/**
 * 图例小样与对照样例：用固定小 SVG 明确两种拓扑的视觉差异。
 * - 交叉：两线相交处跳线弧，没有任何节点，两绳各自编号、互不相通；
 * - 转向环：一根绳的绳身上有空心圆环节点，环两侧是同一根绳、同一个编号。
 */
import { REFERENCE_SAMPLE } from '../core/data.js';
import { toViewPoint, worldToScreen } from '../core/geometry.js';
import type { Pt, ViewSide, ViewTransform } from '../core/types.js';
import { svgEl } from './svg-util.js';

function miniFrame(title: string): { svg: SVGSVGElement; body: SVGGElement } {
  const svg = svgEl('svg', { viewBox: '0 0 180 96', width: 180, height: 96, class: 'mini' });
  svg.append(svgEl('text', { x: 90, y: 14, 'text-anchor': 'middle', 'font-size': 11, 'font-weight': 700, fill: '#374151' }, [title]));
  const body = svgEl('g');
  svg.append(body);
  return { svg, body };
}

export function crossingMini(): SVGSVGElement {
  const { svg, body } = miniFrame('交叉（未连接）');
  // 绳 A 直线穿过；绳 B 在交点走跳线弧
  body.append(
    svgEl('line', { x1: 20, y1: 30, x2: 160, y2: 80, stroke: '#2563eb', 'stroke-width': 2, 'data-id': 'mini-a' }),
    svgEl('path', { d: 'M 20 80 L 84 58 Q 90 44 96 52 L 160 30', fill: 'none', stroke: '#dc2626', 'stroke-width': 2, 'data-id': 'mini-b' }),
    svgEl('text', { x: 14, y: 28, 'font-size': 10, fill: '#2563eb' }, ['#A']),
    svgEl('text', { x: 162, y: 30, 'font-size': 10, fill: '#dc2626' }, ['#B']),
    svgEl('text', { x: 90, y: 92, 'text-anchor': 'middle', 'font-size': 9.5, fill: '#6b7280' }, ['交点处跳线弧、无节点：两根绳没有连在一起']),
  );
  return svg;
}

export function ringMini(): SVGSVGElement {
  const { svg, body } = miniFrame('转向环（同一根绳）');
  body.append(
    svgEl('polyline', { points: '24,78 90,52 156,30', fill: 'none', stroke: '#059669', 'stroke-width': 2 }),
    svgEl('circle', { cx: 90, cy: 52, r: 8, fill: '#fffbeb', stroke: '#b45309', 'stroke-width': 2.4 }),
    svgEl('circle', { cx: 90, cy: 52, r: 2.4, fill: '#b45309' }),
    svgEl('text', { x: 18, y: 80, 'font-size': 10, fill: '#059669' }, ['#C']),
    svgEl('text', { x: 158, y: 30, 'font-size': 10, fill: '#059669' }, ['#C']),
    svgEl('text', { x: 90, y: 92, 'text-anchor': 'middle', 'font-size': 9.5, fill: '#6b7280' }, ['环两侧同色同号：是一根绳绕过实体环']),
  );
  return svg;
}

/** 对照样例：同一组数据在两个视角各画一次，验证左数第二根到观众右侧 */
export function referenceCard(side: ViewSide): SVGSVGElement {
  const rig = REFERENCE_SAMPLE;
  const tr: ViewTransform = { scale: 1.4, tx: 90, ty: 58 };
  const map = (p: Pt): Pt => worldToScreen(toViewPoint(p, side), tr);
  const svg = svgEl('svg', { viewBox: '0 0 180 140', width: 180, height: 140, class: 'mini reference' });
  svg.append(
    svgEl('text', { x: 90, y: 13, 'text-anchor': 'middle', 'font-size': 10.5, 'font-weight': 700, fill: side === 'back' ? '#7c2d12' : '#065f46' }, [
      side === 'back' ? '后台：从提线人左手数' : '前台：观众所见（镜像）',
    ]),
  );
  const slotPts = rig.slots.map((s) => map({ x: s.x, y: s.y }));
  svg.append(
    svgEl('line', {
      x1: slotPts[0]!.x - 10,
      y1: slotPts[0]!.y,
      x2: slotPts[slotPts.length - 1]!.x + 10,
      y2: slotPts[0]!.y,
      stroke: '#78350f',
      'stroke-width': 4,
      'stroke-linecap': 'round',
    }),
  );
  const colors = ['#2563eb', '#dc2626', '#059669'];
  for (const w of rig.wiring) {
    const slot = rig.slots.find((s) => s.index === w.slotIndex)!;
    const attach = rig.attachments.find((a) => a.id === w.attachmentId)!;
    const p1 = map({ x: slot.x, y: slot.y });
    const p2 = map({ x: attach.x, y: attach.y });
    const color = colors[w.slotIndex]!;
    const isSecond = w.slotIndex === 1;
    svg.append(
      svgEl('line', { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, stroke: color, 'stroke-width': isSecond ? 3 : 1.8 }),
      svgEl('circle', { cx: p1.x, cy: p1.y, r: 9, fill: '#fff', stroke: color, 'stroke-width': 2 }),
      svgEl('text', { x: p1.x, y: p1.y + 3.5, 'text-anchor': 'middle', 'font-size': 10, 'font-weight': 700, fill: color }, [String(w.slotIndex + 1)]),
      svgEl('circle', { cx: p2.x, cy: p2.y, r: 4.5, fill: color }),
    );
  }
  for (const a of rig.attachments) {
    const p = map({ x: a.x, y: a.y });
    svg.append(svgEl('text', { x: p.x, y: p.y + 18, 'text-anchor': 'middle', 'font-size': 8.5, fill: '#374151' }, [a.label]));
  }
  // 高亮第 2 根的落点
  const second = rig.wiring.find((w) => w.slotIndex === 1)!;
  const secondAttach = rig.attachments.find((a) => a.id === second.attachmentId)!;
  const sp = map({ x: secondAttach.x, y: secondAttach.y });
  svg.append(
    svgEl('circle', { cx: sp.x, cy: sp.y, r: 8, fill: 'none', stroke: '#dc2626', 'stroke-width': 1.6, 'stroke-dasharray': '3 2' }),
    svgEl('text', { x: 90, y: 134, 'text-anchor': 'middle', 'font-size': 9, fill: '#dc2626' }, [
      side === 'back' ? '第 2 根从左数第二个杆位出发' : '第 2 根落在观众右手侧（红圈）',
    ]),
  );
  return svg;
}
