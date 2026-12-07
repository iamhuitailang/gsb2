// 条形图：把当前各截按世界坐标 x 画出来，标注旧编号、段内起点与当前/原始长度。
// 夹点用紫色夹具表示并可拖动；双夹点冲突带与空隙带直接画在条上。

import type { ClampDef, LayoutResult, SegmentDef } from '../demo/types.js';
import { clear, dom, fmt, hideTooltip, showTooltip, svg } from './dom.js';

const W = 1080;
const H = 210;
const MARGIN = { top: 44, right: 30, bottom: 46, left: 46 };
const BAR_H = 46;
const BAR_Y = 86;

export interface BarChartHandlers {
  onClampDrag: (clampId: string, u: number) => void;
}

export function renderBarChart(
  container: HTMLElement,
  layout: LayoutResult,
  segments: SegmentDef[],
  clamps: ClampDef[],
  totalOriginal: number,
  handlers: BarChartHandlers,
): void {
  clear(container);
  const activeClamps = clamps.filter((c) => c.enabled);

  const xs = layout.placed.flatMap((p) => [p.x0, p.x1]);
  const dataMin = Math.min(0, ...xs);
  const dataMax = Math.max(totalOriginal, ...xs);
  const pad = Math.max(1, (dataMax - dataMin) * 0.06);
  const xMin = dataMin - pad;
  const xMax = dataMax + pad;
  const plotW = W - MARGIN.left - MARGIN.right;
  const scaleX = (x: number): number =>
    MARGIN.left + ((x - xMin) / (xMax - xMin)) * plotW;

  const root = svg('svg', {
    viewBox: `0 0 ${W} ${H}`,
    width: '100%',
    role: 'img',
    'aria-label': '金属条各截当前实际长度与夹点位置',
  });

  // 网格 + x 轴刻度（世界坐标 x）
  const tickCount = 8;
  const step = niceStep((xMax - xMin) / tickCount);
  const tickStart = Math.ceil(xMin / step) * step;
  for (let t = tickStart; t <= xMax + 1e-9; t += step) {
    const px = scaleX(t);
    root.append(
      svg('line', {
        x1: px,
        x2: px,
        y1: MARGIN.top - 12,
        y2: H - MARGIN.bottom + 14,
        class: 'gridline',
      }),
    );
    const label = svg('text', { x: px, y: H - MARGIN.bottom + 30, 'text-anchor': 'middle', class: 'tick-label' });
    label.textContent = fmt(t, 1);
    root.append(label);
  }
  root.append(
    svg('line', {
      x1: MARGIN.left,
      x2: W - MARGIN.right,
      y1: H - MARGIN.bottom + 14,
      y2: H - MARGIN.bottom + 14,
      class: 'baseline',
    }),
  );
  const axisName = svg('text', {
    x: W - MARGIN.right,
    y: H - 6,
    'text-anchor': 'end',
    class: 'axis-label',
  });
  axisName.textContent = '世界坐标 x（画面实际位置）';
  root.append(axisName);

  // 冲突/空隙带（双夹点时，画在两夹点之间）
  for (const conflict of layout.conflicts) {
    const x0 = scaleX(conflict.u0);
    const x1 = scaleX(conflict.u1);
    const band = svg('rect', {
      x: x0,
      y: BAR_Y - 16,
      width: Math.max(2, x1 - x0),
      height: BAR_H + 32,
      class: `conflict-band${conflict.kind === 'slack' ? ' slack' : ''}`,
      rx: 6,
    });
    root.append(band);
    if (conflict.kind === 'overflow') {
      // 45° 阴影线，标记物理上放不下的区域
      for (let hx = x0; hx < x1; hx += 9) {
        root.append(
          svg('line', { x1: hx, y1: BAR_Y - 12, x2: hx + 14, y2: BAR_Y + BAR_H + 12, class: 'hatch-line' }),
        );
      }
    }
    const tag = svg('text', {
      x: (x0 + x1) / 2,
      y: BAR_Y - 22,
      'text-anchor': 'middle',
      class: 'direct-label',
    });
    tag.textContent =
      conflict.kind === 'overflow'
        ? `冲突带：要求比间距多 ${fmt(conflict.gap)}`
        : `空隙带：剩余 ${fmt(-conflict.gap)}`;
    root.append(tag);
  }

  // 片段（2px 表面间隔：相邻 rect 间留 2px）
  layout.placed.forEach((p, pieceIndex) => {
    const g = svg('g', { class: 'piece-group' });
    const x = scaleX(p.x0) + 1;
    const w = Math.max(3, scaleX(p.x1) - scaleX(p.x0) - 2);
    const rect = svg('rect', {
      x,
      y: BAR_Y,
      width: w,
      height: BAR_H,
      class: 'piece-rect',
      fill: `var(--series-${p.colorSlot})`,
      tabindex: 0,
      role: 'button',
      'aria-label': `${p.segmentLabel} 片段 ${p.pieceId}`,
    });
    g.append(rect);

    // 标签按可用宽度分级，任何情况下都不裁剪；放不下的信息进 tooltip 与明细表
    if (w >= 104) {
      const idLabel = svg('text', { x: x + 8, y: BAR_Y + 19, class: 'in-mark-label' });
      idLabel.textContent = `${p.pieceId}｜起点 u=${fmt(p.segU0, 1)}`;
      const lenLabel = svg('text', { x: x + 8, y: BAR_Y + 37, class: 'in-mark-label' });
      lenLabel.textContent = `现长 ${fmt(p.length)}（原 ${fmt(p.originalLength)}）`;
      g.append(idLabel, lenLabel);
    } else if (w >= 44) {
      const idLabel = svg('text', {
        x: x + w / 2,
        y: BAR_Y + BAR_H / 2 + 4,
        'text-anchor': 'middle',
        class: 'in-mark-label',
      });
      idLabel.textContent = p.pieceId;
      g.append(idLabel);
    } else {
      // 过窄：标号放到条上方，相邻窄截用交替高度避免互相压住
      const above = pieceIndex % 2 === 0 ? BAR_Y - 6 : BAR_Y - 20;
      const cx = x + w / 2;
      g.append(svg('line', { x1: cx, x2: cx, y1: BAR_Y - 1, y2: above + 3, stroke: 'var(--baseline)', 'stroke-width': 1 }));
      const out = svg('text', { x: cx, y: above, 'text-anchor': 'middle', class: 'direct-label' });
      out.textContent = p.pieceId;
      g.append(out);
    }

    // 加大命中区
    const hit = svg('rect', {
      x: scaleX(p.x0) - 6,
      y: BAR_Y - 10,
      width: scaleX(p.x1) - scaleX(p.x0) + 12,
      height: BAR_H + 20,
      class: 'piece-hit',
    });
    const tipRows = [
      { key: '旧编号 / 片段', value: `${p.segmentLabel} ${p.pieceId}` },
      { key: '段内起点→终点', value: `u ${fmt(p.segU0, 2)} → ${fmt(p.segU1, 2)}` },
      { key: '材料坐标', value: `u ${fmt(p.u0, 2)} → ${fmt(p.u1, 2)}` },
      { key: '原始长度', value: fmt(p.originalLength) },
      { key: '当前实际长度', value: fmt(p.length) },
      { key: '累计应变', value: `${fmt(p.strain * 100, 1)}%` },
      { key: '世界坐标', value: `x ${fmt(p.x0, 2)} → ${fmt(p.x1, 2)}` },
      { key: '作用事件', value: p.events.length ? p.events.join(' → ') : '无' },
    ];
    const bindTip = (clientX: number, clientY: number): void =>
      showTooltip(`${p.segmentLabel} 片段`, tipRows, clientX, clientY);
    hit.addEventListener('pointermove', (e) => bindTip(e.clientX, e.clientY));
    hit.addEventListener('pointerleave', hideTooltip);
    hit.addEventListener('focus', () => bindTip(rect.getBoundingClientRect().left + 40, rect.getBoundingClientRect().top));
    hit.addEventListener('blur', hideTooltip);
    g.append(hit);
    root.append(g);
  });

  // 夹点
  for (const c of activeClamps) {
    const g = svg('g', { class: 'clamp-mark' });
    const px = scaleX(c.u);
    g.append(
      svg('line', { x1: px, x2: px, y1: BAR_Y - 26, y2: BAR_Y + BAR_H + 26, class: 'clamp-line' }),
    );
    g.append(svg('rect', { x: px - 7, y: BAR_Y - 34, width: 14, height: 9, rx: 2, class: 'clamp-grip' }));
    g.append(svg('rect', { x: px - 7, y: BAR_Y + BAR_H + 25, width: 14, height: 9, rx: 2, class: 'clamp-grip' }));
    const t = svg('text', { x: px + 10, y: BAR_Y - 36, class: 'clamp-text' });
    t.textContent = `${c.label} u=${fmt(c.u, 1)}`;
    g.append(t);

    const hit = svg('rect', {
      x: px - 14,
      y: BAR_Y - 40,
      width: 28,
      height: BAR_H + 80,
      fill: 'transparent',
      style: 'cursor: ew-resize; touch-action: none;',
    });
    g.append(hit);

    const drag = (e: PointerEvent): void => {
      e.preventDefault();
      const rect = root.getBoundingClientRect();
      const svgX = ((e.clientX - rect.left) / rect.width) * W;
      const u = xMin + ((svgX - MARGIN.left) / plotW) * (xMax - xMin);
      handlers.onClampDrag(c.id, Math.max(0, Math.min(totalOriginal, u)));
    };
    hit.addEventListener('pointerdown', (e) => {
      (e.target as Element).setPointerCapture(e.pointerId);
      const move = (ev: PointerEvent): void => drag(ev);
      const up = (): void => {
        hit.removeEventListener('pointermove', move);
        hit.removeEventListener('pointerup', up);
        hideTooltip();
      };
      hit.addEventListener('pointermove', move);
      hit.addEventListener('pointerup', up);
    });
    hit.addEventListener('pointermove', (e) =>
      showTooltip(c.label, [
        { key: '钉住材料坐标', value: `u = ${fmt(c.u, 2)}` },
        { key: '固定世界坐标', value: `x = ${fmt(c.u, 2)}` },
        { key: '操作', value: '拖动改变夹点位置' },
      ], e.clientX, e.clientY),
    );
    hit.addEventListener('pointerleave', hideTooltip);
    root.append(g);
  }

  container.append(root);

  // 图例（颜色跟随批次实体）
  const legend = document.getElementById('bar-legend');
  if (legend) {
    clear(legend);
    for (const s of segments) {
      const item = dom('div', 'legend-item');
      const sw = dom('span', 'legend-swatch');
      sw.style.background = `var(--series-${s.colorSlot})`;
      item.append(sw, dom('span', undefined, `${s.label}（α=${s.alpha.toExponential(0)} /°C）`));
      legend.append(item);
    }
    const clampItem = dom('div', 'legend-item');
    const clampSw = dom('span', 'legend-swatch');
    clampSw.style.background = 'var(--clamp)';
    clampItem.append(clampSw, dom('span', undefined, '夹点（固定点）'));
    legend.append(clampItem);
  }
}

function niceStep(raw: number): number {
  const pow = 10 ** Math.floor(Math.log10(raw));
  const n = raw / pow;
  const nice = n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10;
  return nice * pow;
}
