// 温变折线 ΔT(u) 与应变剖面 ε(u)：都以材料坐标 u 为横轴，
// 因此事件边界、批次拼接点上的台阶/断开直接可见。小双图、单轴、带悬停。

import type { Piece } from '../demo/types.js';
import { clear, fmt, hideTooltip, showTooltip, svg } from './dom.js';

const W = 520;
const H = 230;
const MARGIN = { top: 24, right: 18, bottom: 44, left: 52 };

interface ProfileChartSpec {
  container: HTMLElement;
  totalLength: number;
  spliceCuts: number[];
  ariaLabel: string;
  yLabel: string;
  segments: { u0: number; u1: number; value: number; dT?: number; events?: string[] }[];
  formatY: (v: number) => string;
  zeroBaseline?: boolean;
}

function niceStep(raw: number): number {
  if (raw <= 0) return 1;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const n = raw / pow;
  const nice = n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10;
  return nice * pow;
}

export function renderProfileChart(spec: ProfileChartSpec): void {
  const { container, totalLength, segments: segs } = spec;
  clear(container);

  const values = segs.flatMap((s) => [s.value]);
  let vMin = Math.min(0, ...values);
  let vMax = Math.max(0, ...values);
  if (Math.abs(vMax - vMin) < 1e-9) {
    vMax += 1;
    vMin -= 1;
  }
  const vPad = (vMax - vMin) * 0.12;
  vMin -= vPad;
  vMax += vPad;

  const plotW = W - MARGIN.left - MARGIN.right;
  const plotH = H - MARGIN.top - MARGIN.bottom;
  const sx = (u: number): number => MARGIN.left + (u / totalLength) * plotW;
  const sy = (v: number): number => MARGIN.top + (1 - (v - vMin) / (vMax - vMin)) * plotH;

  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: '100%', role: 'img', 'aria-label': spec.ariaLabel });

  // y 网格
  const yStep = niceStep((vMax - vMin) / 4);
  const yStart = Math.ceil(vMin / yStep) * yStep;
  for (let v = yStart; v <= vMax + 1e-9; v += yStep) {
    const py = sy(v);
    root.append(svg('line', { x1: MARGIN.left, x2: W - MARGIN.right, y1: py, y2: py, class: 'gridline' }));
    const lab = svg('text', { x: MARGIN.left - 8, y: py + 4, 'text-anchor': 'end', class: 'tick-label' });
    lab.textContent = spec.formatY(v);
    root.append(lab);
  }

  // 零基线
  if (vMin < 0 && vMax > 0) {
    root.append(
      svg('line', { x1: MARGIN.left, x2: W - MARGIN.right, y1: sy(0), y2: sy(0), class: 'baseline' }),
    );
  }

  // 批次拼接点：竖虚线用轴线色的 hairline 表达"断开位置"
  for (const cut of spec.spliceCuts) {
    if (cut <= 0 || cut >= totalLength) continue;
    const px = sx(cut);
    root.append(
      svg('line', {
        x1: px,
        x2: px,
        y1: MARGIN.top - 6,
        y2: H - MARGIN.bottom,
        stroke: 'var(--baseline)',
        'stroke-width': 1,
        'stroke-dasharray': '3 4',
      }),
    );
    // 太靠近右边缘时只留虚线，文字会和轴标题/刻度相撞；位置信息在条形图与明细表都有
    if (cut < totalLength * 0.9) {
      const cutLab = svg('text', { x: px, y: H - 8, 'text-anchor': 'middle', class: 'axis-label' });
      cutLab.textContent = `拼接 u=${fmt(cut, 0)}`;
      root.append(cutLab);
    }
  }

  // x 轴刻度（材料坐标 u）
  const xStep = niceStep(totalLength / 6);
  for (let u = 0; u <= totalLength + 1e-9; u += xStep) {
    const lab = svg('text', { x: sx(u), y: H - MARGIN.bottom + 20, 'text-anchor': 'middle', class: 'tick-label' });
    lab.textContent = fmt(u, 0);
    root.append(lab);
  }
  const xName = svg('text', { x: MARGIN.left, y: H - 4, 'text-anchor': 'start', class: 'axis-label' });
  xName.textContent = '材料坐标 u（原始身份）';
  root.append(xName);
  const yName = svg('text', {
    x: 14,
    y: MARGIN.top + plotH / 2,
    transform: `rotate(-90 14 ${MARGIN.top + plotH / 2})`,
    'text-anchor': 'middle',
    class: 'axis-label',
  });
  yName.textContent = spec.yLabel;
  root.append(yName);

  // 台阶折线：每段内部恒定，边界处垂直跳变
  const pts: string[] = [];
  for (const s of segs) {
    pts.push(`${sx(s.u0)},${sy(s.value)}`, `${sx(s.u1)},${sy(s.value)}`);
  }
  root.append(
    svg('polyline', {
      points: pts.join(' '),
      fill: 'none',
      stroke: 'var(--series-1)',
      'stroke-width': 2,
      'stroke-linejoin': 'round',
      'stroke-linecap': 'round',
    }),
  );

  // 端点标记（≥8px，带表面环）
  for (const s of segs) {
    const dot = svg('circle', {
      cx: sx(s.u1),
      cy: sy(s.value),
      r: 4,
      fill: 'var(--series-1)',
      stroke: 'var(--surface-1)',
      'stroke-width': 2,
    });
    root.append(dot);
  }

  // 悬停命中：每段一条 24px 高的透明带
  for (const s of segs) {
    const hit = svg('rect', {
      x: sx(s.u0),
      y: MARGIN.top,
      width: Math.max(4, sx(s.u1) - sx(s.u0)),
      height: plotH,
      fill: 'transparent',
      style: 'cursor: crosshair;',
    });
    const rows = [
      { key: '材料区间', value: `u ${fmt(s.u0, 1)} → ${fmt(s.u1, 1)}` },
      { key: spec.yLabel, value: spec.formatY(s.value) },
    ];
    if (s.dT !== undefined) rows.push({ key: '累计 ΔT', value: `${fmt(s.dT, 0)} °C` });
    if (s.events && s.events.length) rows.push({ key: '生效事件', value: s.events.join(' → ') });
    hit.addEventListener('pointermove', (e) => showTooltip(spec.yLabel, rows, e.clientX, e.clientY));
    hit.addEventListener('pointerleave', hideTooltip);
    root.append(hit);
  }

  container.append(root);
}

/** 把温度采样点（含重复 u 的跳变）整理成台阶段 */
export function renderTemperatureChart(
  container: HTMLElement,
  profile: { u: number; dT: number }[],
  totalLength: number,
  spliceCuts: number[],
): void {
  const segs = [];
  for (let i = 0; i < profile.length - 1; i += 1) {
    segs.push({ u0: profile[i].u, u1: profile[i + 1].u, value: profile[i].dT, dT: profile[i].dT });
  }
  renderProfileChart({
    container,
    totalLength,
    spliceCuts,
    ariaLabel: '温变折线 ΔT 随材料坐标 u 的台阶图',
    yLabel: 'ΔT (°C)',
    segments: segs,
    formatY: (v) => `${fmt(v, 0)}`,
  });
}

/** 应变剖面：每截一个恒定应变台阶 */
export function renderStrainChart(
  container: HTMLElement,
  pieces: Piece[],
  totalLength: number,
  spliceCuts: number[],
): void {
  const segs = pieces.map((p) => ({
    u0: p.u0,
    u1: p.u1,
    value: p.strain * 100,
    events: p.events,
  }));
  renderProfileChart({
    container,
    totalLength,
    spliceCuts,
    ariaLabel: '累计应变 ε 随材料坐标 u 的台阶图',
    yLabel: 'ε (%)',
    segments: segs,
    formatY: (v) => `${fmt(v, 1)}%`,
  });
}
