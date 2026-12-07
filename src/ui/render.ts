/**
 * 双视图 SVG 渲染。
 *
 * 防编号串用的关键实现：
 * 1) 每个图形元素都带 data-id（稳定 id），事件只回传 data-id，编号经 id 反查；
 * 2) 交叉处后绘制的绳走跳线弧（无节点），转向环画空心圆环（实体节点），
 *    两种语义在图形上不可能混淆；
 * 3) 前后台共用同一绘制函数，仅传入不同的视角坐标映射，绳号标签内容只来自 string.number。
 */
import {
  findCrossings,
  polylineMidpoint,
  stringPolyline,
  toViewPoint,
  worldToScreen,
} from '../core/geometry.js';
import type { BoardData, Pt, ViewSide, ViewTransform } from '../core/types.js';
import { stringColor, svgEl } from './svg-util.js';

export interface RenderOptions {
  selectedId: string | null;
  previewLengths?: Record<string, number> | null;
}

const W = 420;
const H = 460;

function tr(p: Pt, side: ViewSide, t: ViewTransform): Pt {
  return worldToScreen(toViewPoint(p, side), t);
}

/** 纸偶身体示意（仅装饰，挂点才是可交互元素） */
function drawPuppetBody(data: BoardData, side: ViewSide, t: ViewTransform): SVGGElement {
  const g = svgEl('g', { class: 'puppet-body' });
  const at = (id: string) => {
    const a = data.attachments.find((x) => x.id === id)!;
    return tr({ x: a.x, y: a.y }, side, t);
  };
  const head = at('a-head');
  const back = at('a-back');
  const hl = at('a-hand-l');
  const hr = at('a-hand-r');
  const kl = at('a-knee-l');
  const kr = at('a-knee-r');

  g.append(
    svgEl('ellipse', { cx: head.x, cy: head.y + 10, rx: 13 * t.scale, ry: 15 * t.scale, fill: '#f5e9d3', stroke: '#a16207', 'stroke-width': 1.5 }),
    svgEl('line', { x1: head.x, y1: head.y + 24, x2: back.x, y2: back.y - 6, stroke: '#a16207', 'stroke-width': 2 }),
    svgEl('ellipse', { cx: back.x, cy: back.y + 8, rx: 16 * t.scale, ry: 22 * t.scale, fill: '#fef3c7', stroke: '#a16207', 'stroke-width': 1.5 }),
    svgEl('line', { x1: back.x - 8 * t.scale, y1: back.y + 2, x2: hl.x, y2: hl.y, stroke: '#a16207', 'stroke-width': 2, 'stroke-linecap': 'round' }),
    svgEl('line', { x1: back.x + 8 * t.scale, y1: back.y + 2, x2: hr.x, y2: hr.y, stroke: '#a16207', 'stroke-width': 2, 'stroke-linecap': 'round' }),
    svgEl('line', { x1: back.x, y1: back.y + 26, x2: kl.x, y2: kl.y, stroke: '#a16207', 'stroke-width': 2, 'stroke-linecap': 'round' }),
    svgEl('line', { x1: back.x, y1: back.y + 26, x2: kr.x, y2: kr.y, stroke: '#a16207', 'stroke-width': 2, 'stroke-linecap': 'round' }),
  );
  return g;
}

/** 跳线弧：在另一根绳的跨越点处，沿本绳方向画一个小半圆，表示「不相连」 */
function jumpArcPath(pts: Pt[], cross: Pt, radius: number): string {
  // 找到交点所在线段，取其方向作为弧线切线方向
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) continue;
    const ux = dx / len;
    const uy = dy / len;
    // 交点在线段上的粗判
    const ta = ((cross.x - a.x) * ux + (cross.y - a.y) * uy) / len;
    if (ta < -0.02 || ta > 1.02) continue;
    const nx = -uy;
    const ny = ux;
    const p1 = { x: cross.x - ux * radius, y: cross.y - uy * radius };
    const pm = { x: cross.x + nx * radius * 1.4, y: cross.y + ny * radius * 1.4 };
    const p2 = { x: cross.x + ux * radius, y: cross.y + uy * radius };
    return `M ${p1.x} ${p1.y} Q ${pm.x} ${pm.y} ${p2.x} ${p2.y}`;
  }
  return '';
}

export function renderBoard(
  data: BoardData,
  side: ViewSide,
  t: ViewTransform,
  opts: RenderOptions,
): SVGSVGElement {
  const svg = svgEl('svg', {
    class: `board board-${side}`,
    viewBox: `0 0 ${W} ${H}`,
    width: W,
    height: H,
  });
  svg.dataset.side = side;

  // 提线杆
  const barPts = data.barSlots.map((s) => tr({ x: s.x, y: s.y }, side, t));
  const barY = barPts[0]?.y ?? 40;
  svg.append(
    svgEl('line', {
      x1: barPts[0]!.x - 18,
      y1: barY,
      x2: barPts[barPts.length - 1]!.x + 18,
      y2: barY,
      stroke: '#78350f',
      'stroke-width': 5,
      'stroke-linecap': 'round',
    }),
  );

  svg.append(drawPuppetBody(data, side, t));

  const crossings = findCrossings(data);
  // 每根绳在本视图的屏幕折线
  const screenLines = data.strings.map((s) => {
    const world = stringPolyline(data, s);
    return { s, world, screen: world.map((p) => tr(p, side, t)) };
  });

  // 先画绳身：有交叉的绳，后画者在交点走跳线弧 —— 交叉无节点
  for (const { s, world, screen } of screenLines) {
    if (!s.active) continue;
    const color = stringColor(s.number, s.active);
    const selected = opts.selectedId === s.id;
    const myCrossings = crossings.filter((c) => c.stringA === s.id || c.stringB === s.id);
    if (myCrossings.length === 0 || screen.length !== 2) {
      // 含环的折线/无交叉直线直接连画（环节点单独绘制，语义清晰）
      svg.append(
        svgEl('polyline', {
          points: screen.map((p) => `${p.x},${p.y}`).join(' '),
          fill: 'none',
          stroke: color,
          'stroke-width': selected ? 3.4 : 2,
          'stroke-linejoin': 'round',
          class: 'string-line',
          'data-id': s.id,
        }),
      );
    } else {
      // 在每个交叉点把本绳断开并加跳线弧；按交点沿绳身方向的投影参数从前到后排序
      // 此分支只处理 screen.length === 2 的直线绳（含环折线走上方的 polyline 分支）
      const [p0, p1] = screen;
      const segLen2 = (p1!.x - p0!.x) ** 2 + (p1!.y - p0!.y) ** 2;
      const start = screen[0]!;
      let d = `M ${start.x} ${start.y}`;
      const crossesOnMe = myCrossings
        .map((c) => {
          const sp = tr(c.at, side, t);
          const order = ((sp.x - p0!.x) * (p1!.x - p0!.x) + (sp.y - p0!.y) * (p1!.y - p0!.y)) / segLen2;
          return { sp, order };
        })
        .sort((a, b) => a.order - b.order);
      for (const cross of crossesOnMe) {
        d += ` L ${cross.sp.x} ${cross.sp.y}`;
        const arc = jumpArcPath(screen, cross.sp, 7);
        if (arc) d += ` ${arc}`;
      }
      const end = screen[screen.length - 1]!;
      d += ` L ${end.x} ${end.y}`;
      svg.append(
        svgEl('path', {
          d,
          fill: 'none',
          stroke: color,
          'stroke-width': selected ? 3.4 : 2,
          class: 'string-line',
          'data-id': s.id,
        }),
      );
    }

    // 绳号徽章：取绳身中点，内容只来自 number —— 镜像/缩放都不变
    const midWorld = polylineMidpoint(world);
    const mid = tr(midWorld, side, t);
    const badge = svgEl(
      'g',
      { class: 'string-badge', 'data-id': s.id },
      [
        svgEl('circle', { cx: mid.x, cy: mid.y, r: 10, fill: '#ffffff', stroke: color, 'stroke-width': 2 }),
        svgEl('text', { x: mid.x, y: mid.y + 4, 'text-anchor': 'middle', 'font-size': 12, 'font-weight': 700, fill: color }, [String(s.number)]),
      ],
    );
    svg.append(badge);
  }

  // 停用绳：虚线残影式绘制，仍显示编号但明确不可用
  for (const { s, screen } of screenLines) {
    if (s.active) continue;
    svg.append(
      svgEl('polyline', {
        points: screen.map((p) => `${p.x},${p.y}`).join(' '),
        fill: 'none',
        stroke: stringColor(s.number, false),
        'stroke-width': 1.6,
        'stroke-dasharray': '5 4',
        class: 'string-line inactive',
        'data-id': s.id,
      }),
    );
    const mid = tr(polylineMidpoint(stringPolyline(data, s)), side, t);
    svg.append(
      svgEl('g', { class: 'string-badge inactive', 'data-id': s.id }, [
        svgEl('circle', { cx: mid.x, cy: mid.y, r: 10, fill: '#f3f4f6', stroke: '#9ca3af', 'stroke-width': 1.6, 'stroke-dasharray': '3 2' }),
        svgEl('text', { x: mid.x, y: mid.y + 4, 'text-anchor': 'middle', 'font-size': 12, 'font-weight': 700, fill: '#6b7280' }, [String(s.number)]),
      ]),
    );
  }

  // 转向环：实体空心圆环，绳连续穿过；与交叉跳线在视觉上明确区分
  for (const ring of data.guideRings) {
    const p = tr({ x: ring.x, y: ring.y }, side, t);
    const usedBy = data.strings.filter((s) => s.route.some((h) => h.ringId === ring.id));
    svg.append(
      svgEl('g', { class: 'guide-ring' }, [
        svgEl('circle', { cx: p.x, cy: p.y, r: 8, fill: '#fffbeb', stroke: '#b45309', 'stroke-width': 2.4 }),
        svgEl('circle', { cx: p.x, cy: p.y, r: 2.5, fill: '#b45309' }),
        svgEl('title', {}, [`转向环 ${ring.id}；穿过绳：${usedBy.map((s) => `#${s.number}`).join('、')}`]),
      ]),
    );
  }

  // 杆位（可点选；标注左起序号——这是物理位置，不是绳号）
  for (const slot of data.barSlots) {
    const p = tr({ x: slot.x, y: slot.y }, side, t);
    const owner = data.strings.find((s) => s.fromSlotId === slot.id);
    const selected = opts.selectedId === slot.id;
    svg.append(
      svgEl('g', { class: 'slot', 'data-id': slot.id }, [
        svgEl('rect', { x: p.x - 7, y: p.y - 7, width: 14, height: 14, rx: 3, fill: selected ? '#fde68a' : '#fef3c7', stroke: '#92400e', 'stroke-width': 1.6 }),
        svgEl('text', { x: p.x, y: p.y + 4, 'text-anchor': 'middle', 'font-size': 9, fill: '#92400e' }, [String(slot.index + 1)]),
        svgEl('title', {}, [`杆位左起第 ${slot.index + 1} 位${owner ? `；当前穿 #${owner.number} 绳` : '；空'}`]),
      ]),
    );
  }

  // 挂点 + 换线残影提示（旧挂点仍可读）
  for (const a of data.attachments) {
    const p = tr({ x: a.x, y: a.y }, side, t);
    const selected = opts.selectedId === a.id;
    const ghostHere = data.ghosts.find((g) => g.oldAttachmentId === a.id);
    svg.append(
      svgEl('g', { class: 'attachment', 'data-id': a.id }, [
        svgEl('circle', { cx: p.x, cy: p.y, r: selected ? 7 : 5.5, fill: selected ? '#1d4ed8' : '#1e40af', stroke: '#fff', 'stroke-width': 1.5 }),
        svgEl('text', { x: p.x + 9, y: p.y + 4, 'font-size': 11, fill: '#1f2937' }, [a.label]),
        svgEl('title', {}, [`挂点：${a.label}（观众${a.audienceSide === 'left' ? '左手' : a.audienceSide === 'right' ? '右手' : '正中'}侧）`]),
      ]),
    );
    if (ghostHere) {
      svg.append(
        svgEl('g', { class: 'ghost-hint' }, [
          svgEl('circle', { cx: p.x - 12, cy: p.y - 10, r: 8, fill: '#fff7ed', stroke: '#ea580c', 'stroke-width': 1.6, 'stroke-dasharray': '3 2' }),
          svgEl('text', { x: p.x - 12, y: p.y - 6, 'text-anchor': 'middle', 'font-size': 10, 'font-weight': 700, fill: '#ea580c' }, [`#${ghostHere.stringNumber}旧`]),
          svgEl('title', {}, [ghostHere.note]),
        ]),
      );
    }
  }

  // 预览线长：选中绳旁显示当前时刻应调长度
  if (opts.previewLengths && opts.selectedId) {
    const s = data.strings.find((x) => x.id === opts.selectedId);
    if (s) {
      const len = opts.previewLengths[s.id];
      if (len !== undefined) {
        const mid = tr(polylineMidpoint(stringPolyline(data, s)), side, t);
        svg.append(
          svgEl('g', { class: 'length-tag' }, [
            svgEl('rect', { x: mid.x + 12, y: mid.y - 22, width: 58, height: 18, rx: 4, fill: '#111827' }),
            svgEl('text', { x: mid.x + 41, y: mid.y - 9, 'text-anchor': 'middle', 'font-size': 11, fill: '#f9fafb' }, [`#${s.number} ${len.toFixed(1)}cm`]),
          ]),
        );
      }
    }
  }

  // 视角方位标
  svg.append(
    svgEl('text', { x: 10, y: 20, 'font-size': 12, 'font-weight': 700, fill: side === 'back' ? '#7c2d12' : '#065f46' }, [
      side === 'back' ? '后台视角（提线人；左=提线人左手）' : '前台视角（观众；左=观众左手，镜像）',
    ]),
  );
  return svg;
}
