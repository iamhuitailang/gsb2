/**
 * SVG 俯视图渲染器。
 * 世界坐标单位 cm，屏幕坐标做等比缩放并翻转 y 轴（世界 y 向上为正）。
 * 只负责把纯几何计算结果画出来，不包含任何判定逻辑。
 */

import {
  Board,
  Booth,
  LEGIBILITY_RULES,
  RouteNode,
  Vec,
  boardPointAt,
  boothCorners,
} from './geometry';
import { LegibilitySnapshot } from './legibility';
import { RouteAnalysis, pointAtS } from './route';
import { Interval } from './visibility';

export interface ViewTransform {
  scale: number;
  /** 世界原点在 SVG 内的像素坐标 */
  ox: number;
  oy: number;
}

export interface RenderSelection {
  boardId: string | null;
}

export interface RenderInput {
  boards: Board[];
  booths: Booth[];
  route: RouteNode[];
  analysis: RouteAnalysis | null;
  snapshot: LegibilitySnapshot | null;
  observer: Vec | null;
  transform: ViewTransform;
  selection: RenderSelection;
}

const COLORS = {
  board: '#334155',
  boardBack: '#94a3b8',
  booth: '#b45309',
  boothFill: 'rgba(180,83,9,0.18)',
  route: '#0f766e',
  routeNode: '#0f766e',
  readable: '#16a34a',
  visibleOnly: '#f59e0b',
  observer: '#dc2626',
  firstSeen: '#7c3aed',
  normal: '#64748b',
};

export function worldToScreen(p: Vec, t: ViewTransform): Vec {
  return { x: t.ox + p.x * t.scale, y: t.oy - p.y * t.scale };
}

export function screenToWorld(p: Vec, t: ViewTransform): Vec {
  return { x: (p.x - t.ox) / t.scale, y: (t.oy - p.y) / t.scale };
}

function el(tag: string, attrs: Record<string, string | number>): SVGElement {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, val] of Object.entries(attrs)) node.setAttribute(k, String(val));
  return node;
}

/** 根据世界内容范围与画布尺寸计算等比变换 */
export function fitTransform(
  worldBounds: { minX: number; minY: number; maxX: number; maxY: number },
  width: number,
  height: number,
  padding = 40,
): ViewTransform {
  const w = worldBounds.maxX - worldBounds.minX;
  const h = worldBounds.maxY - worldBounds.minY;
  const scale = Math.min((width - padding * 2) / w, (height - padding * 2) / h);
  const cx = (worldBounds.minX + worldBounds.maxX) / 2;
  const cy = (worldBounds.minY + worldBounds.maxY) / 2;
  return {
    scale,
    ox: width / 2 - cx * scale,
    oy: height / 2 + cy * scale,
  };
}

function renderBooth(svg: SVGSVGElement, booth: Booth, t: ViewTransform): void {
  const corners = boothCorners(booth);
  const poly = el('polygon', {
    points: corners.map((c) => {
      const s = worldToScreen(c, t);
      return `${s.x},${s.y}`;
    }).join(' '),
    fill: COLORS.boothFill,
    stroke: COLORS.booth,
    'stroke-width': 2,
  });
  svg.appendChild(poly);
  const labelAt = worldToScreen(booth.center, t);
  const label = el('text', {
    x: labelAt.x,
    y: labelAt.y,
    'text-anchor': 'middle',
    'dominant-baseline': 'middle',
    'font-size': 11,
    fill: COLORS.booth,
  });
  label.textContent = booth.id;
  svg.appendChild(label);
}

function boardSubInterval(
  board: Board,
  iv: Interval,
  t: ViewTransform,
  color: string,
  width: number,
): SVGElement {
  const p1 = boardPointAt(board, iv.lo);
  const p2 = boardPointAt(board, iv.hi);
  return el('line', {
    x1: worldToScreen(p1, t).x,
    y1: worldToScreen(p1, t).y,
    x2: worldToScreen(p2, t).x,
    y2: worldToScreen(p2, t).y,
    stroke: color,
    'stroke-width': width,
    'stroke-linecap': 'round',
  });
}

function renderBoard(
  svg: SVGSVGElement,
  board: Board,
  input: RenderInput,
): void {
  const t = input.transform;
  const a = worldToScreen(board.a, t);
  const b = worldToScreen(board.b, t);

  // 板本体（粗灰线）
  svg.appendChild(el('line', {
    x1: a.x, y1: a.y, x2: b.x, y2: b.y,
    stroke: COLORS.boardBack, 'stroke-width': 8, 'stroke-linecap': 'butt',
  }));

  // 法线小箭头（正面方向）
  const mid = boardPointAt(board, 0.5);
  const nEnd: Vec = { x: mid.x + board.normal.x * 60, y: mid.y + board.normal.y * 60 };
  const ns = worldToScreen(nEnd, t);
  const ms = worldToScreen(mid, t);
  svg.appendChild(el('line', {
    x1: ms.x, y1: ms.y, x2: ns.x, y2: ns.y,
    stroke: COLORS.normal, 'stroke-width': 1.5,
    'marker-end': 'url(#arrow-normal)',
  }));

  const result = input.snapshot?.results.find((r) => r.boardId === board.id);
  if (result) {
    // 可见但未达可读的部分：橙色
    for (const iv of result.visibleSegments) {
      svg.appendChild(boardSubInterval(board, iv, t, COLORS.visibleOnly, 5));
    }
    // 可读部分：绿色（画在橙色之上）
    for (const iv of result.readableSegments) {
      svg.appendChild(boardSubInterval(board, iv, t, COLORS.readable, 6));
    }
  }

  // 板边线与端点
  svg.appendChild(el('line', {
    x1: a.x, y1: a.y, x2: b.x, y2: b.y,
    stroke: COLORS.board, 'stroke-width': 1.5,
  }));

  const isSelected = input.selection.boardId === board.id;
  // 标签放在板背面一侧（与法线相反），避免盖住正面的可读着色
  const labelAt = worldToScreen(
    { x: mid.x - board.normal.x * 42, y: mid.y - board.normal.y * 42 },
    t,
  );
  const label = el('text', {
    x: labelAt.x,
    y: labelAt.y,
    'text-anchor': 'middle',
    'dominant-baseline': 'middle',
    'font-size': 12,
    'font-weight': isSelected ? 700 : 500,
    fill: COLORS.board,
    stroke: '#ffffff',
    'stroke-width': 3,
    'paint-order': 'stroke',
  });
  label.textContent = `${board.id} · h=${board.letterHeight}`;
  svg.appendChild(label);
}

function renderRoute(svg: SVGSVGElement, input: RenderInput): void {
  const { route, transform: t, analysis } = input;
  if (route.length < 2) return;

  // 走线底线
  for (let i = 0; i < route.length - 1; i++) {
    svg.appendChild(el('line', {
      x1: worldToScreen(route[i].pos, t).x,
      y1: worldToScreen(route[i].pos, t).y,
      x2: worldToScreen(route[i + 1].pos, t).x,
      y2: worldToScreen(route[i + 1].pos, t).y,
      stroke: COLORS.route,
      'stroke-width': 2.5,
      'stroke-dasharray': '7 5',
    }));
  }

  // 走线上的可读 s 区间（按板着色为绿色粗段，选哪块板就只画哪块）
  if (analysis) {
    const selectedId = input.selection.boardId;
    for (const per of analysis.perBoard) {
      if (selectedId && per.boardId !== selectedId) continue;
      for (const range of per.readableSRanges) {
        const p1 = pointAtS(input.route, range.lo);
        const p2 = pointAtS(input.route, range.hi);
        svg.appendChild(el('line', {
          x1: worldToScreen(p1, t).x,
          y1: worldToScreen(p1, t).y,
          x2: worldToScreen(p2, t).x,
          y2: worldToScreen(p2, t).y,
          stroke: COLORS.readable,
          'stroke-width': 9,
          opacity: 0.35,
          'stroke-linecap': 'round',
        }));
      }
      // 第一次看到的位置：紫色菱形
      if (per.firstSeen && (!selectedId || per.boardId === selectedId)) {
        const s = worldToScreen(per.firstSeen.pos, t);
        svg.appendChild(el('rect', {
          x: s.x - 5, y: s.y - 5, width: 10, height: 10,
          transform: `rotate(45 ${s.x} ${s.y})`,
          fill: COLORS.firstSeen,
        }));
      }
    }
  }

  // 拐点
  for (const node of route) {
    const s = worldToScreen(node.pos, t);
    svg.appendChild(el('circle', {
      cx: s.x, cy: s.y, r: 4.5,
      fill: '#fff', stroke: COLORS.routeNode, 'stroke-width': 2,
    }));
  }
}

function renderObserver(svg: SVGSVGElement, input: RenderInput): void {
  if (!input.observer) return;
  const s = worldToScreen(input.observer, input.transform);
  svg.appendChild(el('circle', {
    cx: s.x, cy: s.y, r: 7,
    fill: COLORS.observer, stroke: '#fff', 'stroke-width': 2,
  }));
  // 观察点到各板最近点的视线（细灰虚线）
  if (input.snapshot) {
    for (const r of input.snapshot.results) {
      const board = input.boards.find((b) => b.id === r.boardId)!;
      const target = boardPointAt(board, r.nearestT);
      const ts = worldToScreen(target, input.transform);
      svg.appendChild(el('line', {
        x1: s.x, y1: s.y, x2: ts.x, y2: ts.y,
        stroke: r.readable ? COLORS.readable : COLORS.boardBack,
        'stroke-width': 1,
        'stroke-dasharray': '3 4',
        opacity: 0.7,
      }));
    }
  }
}

function ensureDefs(svg: SVGSVGElement): void {
  if (svg.querySelector('defs')) return;
  const defs = el('defs', {});
  const marker = el('marker', {
    id: 'arrow-normal',
    markerWidth: 8, markerHeight: 8,
    refX: 6, refY: 3,
    orient: 'auto',
    markerUnits: 'strokeWidth',
  });
  marker.appendChild(el('path', { d: 'M0,0 L6,3 L0,6 Z', fill: COLORS.normal }));
  defs.appendChild(marker);
  svg.appendChild(defs);
}

export function render(svg: SVGSVGElement, input: RenderInput): void {
  svg.innerHTML = '';
  ensureDefs(svg);
  for (const booth of input.booths) renderBooth(svg, booth, input.transform);
  renderRoute(svg, input);
  for (const board of input.boards) renderBoard(svg, board, input);
  renderObserver(svg, input);
}

export { COLORS, LEGIBILITY_RULES };
