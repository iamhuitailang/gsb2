import { localEdge, rotatedSize, worldEdge } from '../domain/geometry';
import type { Store } from '../domain/store';
import type { SideId } from '../domain/types';

type AppState = ReturnType<Store['getState']>;
type FragmentState = AppState['fragments'][number];

const CELL = 26;
const PAD = 40;
const COLORS = ['#4f7cff', '#00a38a', '#d97706', '#9333ea', '#dc2626'];
const VERDICT_COLOR: Record<string, string> = {
  aligned: '#16a34a',
  contradiction: '#dc2626',
  unknown: '#ca8a04',
};

export interface BoardCallbacks {
  onDrag: (id: string, dxWorld: number, dyWorld: number) => void;
  onSelect: (id: string) => void;
  onPickEdge: (id: string, side: SideId) => void;
}

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K): SVGElementTagNameMap[K] {
  return document.createElementNS('http://www.w3.org/2000/svg', tag);
}

function setAttrs(el: SVGElement, attrs: Record<string, string | number>): void {
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
}

function colorFor(id: string, fragments: FragmentState[]): string {
  const idx = fragments.findIndex((f) => f.spec.id === id);
  return COLORS[idx % COLORS.length];
}

/** 世界格点坐标 → SVG 像素坐标（y 轴翻回屏幕方向） */
function toPx(wx: number, wy: number): { x: number; y: number } {
  return { x: PAD + wx * CELL, y: PAD + wy * CELL };
}

export function renderBoard(
  svg: SVGSVGElement,
  state: AppState,
  callbacks: BoardCallbacks,
): void {
  svg.innerHTML = '';
  const worldW = 90;
  const worldH = 34;
  const pxW = PAD * 2 + worldW * CELL;
  const pxH = PAD * 2 + worldH * CELL;
  setAttrs(svg, { viewBox: `0 0 ${pxW} ${pxH}`, width: '100%', height: '100%' });

  // ---- 方格纸背景 ----
  const defs = svgEl('defs');
  defs.innerHTML = `
    <pattern id="grid-small" width="${CELL}" height="${CELL}" patternUnits="userSpaceOnUse" x="${PAD}" y="${PAD}">
      <path d="M ${CELL} 0 L 0 0 0 ${CELL}" fill="none" stroke="#e2e8f0" stroke-width="1"/>
    </pattern>
    <pattern id="grid-big" width="${CELL * 5}" height="${CELL * 5}" patternUnits="userSpaceOnUse" x="${PAD}" y="${PAD}">
      <path d="M ${CELL * 5} 0 L 0 0 0 ${CELL * 5}" fill="none" stroke="#cbd5e1" stroke-width="1.5"/>
    </pattern>`;
  svg.appendChild(defs);
  const bg = svgEl('rect');
  setAttrs(bg, { x: PAD, y: PAD, width: worldW * CELL, height: worldH * CELL, fill: '#fbfdff', stroke: '#94a3b8' });
  svg.appendChild(bg);
  for (const id of ['grid-small', 'grid-big']) {
    const p = svgEl('rect');
    setAttrs(p, { x: PAD, y: PAD, width: worldW * CELL, height: worldH * CELL, fill: `url(#${id})` });
    svg.appendChild(p);
  }
  // 坐标刻度
  for (let gx = 0; gx <= worldW; gx += 5) {
    const { x, y } = toPx(gx, 0);
    const t = svgEl('text');
    setAttrs(t, { x, y: y - 12, 'text-anchor': 'middle', 'font-size': 11, fill: '#94a3b8' });
    t.textContent = String(gx);
    svg.appendChild(t);
  }
  for (let gy = 0; gy <= worldH; gy += 5) {
    const { x, y } = toPx(0, gy);
    const t = svgEl('text');
    setAttrs(t, { x: x - 14, y: y + 4, 'text-anchor': 'middle', 'font-size': 11, fill: '#94a3b8' });
    t.textContent = String(gy);
    svg.appendChild(t);
  }

  const trial = state.trial;

  // ---- 已确认接缝 ----
  for (const seam of state.seams) {
    const fa = state.fragments.find((f) => f.spec.id === seam.fragmentA)!;
    const ea = worldEdgeGeom(fa, seam.sideA);
    const start = toPx(ea.head.x, ea.head.y);
    const end = toPx(ea.head.x + ea.tangent.x * ea.length, ea.head.y + ea.tangent.y * ea.length);
    const line = svgEl('line');
    setAttrs(line, {
      x1: start.x,
      y1: start.y,
      x2: end.x,
      y2: end.y,
      stroke: '#7c3aed',
      'stroke-width': 5,
      'stroke-linecap': 'round',
      opacity: 0.55,
    });
    svg.appendChild(line);
    const label = svgEl('text');
    setAttrs(label, {
      x: (start.x + end.x) / 2,
      y: (start.y + end.y) / 2 - 8,
      'text-anchor': 'middle',
      'font-size': 11,
      fill: '#6d28d9',
      'font-weight': 700,
    });
    label.textContent = `✓ ${fa.spec.label}${seam.sideA}`;
    svg.appendChild(label);
  }

  // ---- 残片 ----
  for (const f of state.fragments) {
    renderFragment(svg, f, state, callbacks);
  }

  // ---- 试接接缝标注 ----
  if (trial) {
    renderTrialOverlay(svg, state);
  }
}

function worldEdgeGeom(f: FragmentState, side: SideId) {
  return worldEdge(side, f.spec.width, f.spec.height, f.pose, f.spec.edges[side].length);
}

function renderFragment(
  svg: SVGSVGElement,
  f: FragmentState,
  state: AppState,
  callbacks: BoardCallbacks,
): void {
  const { spec, pose } = f;
  const size = rotatedSize(spec.width, spec.height, pose.rotation);
  const p0 = toPx(pose.originX, pose.originY);
  const color = colorFor(spec.id, state.fragments);
  const selected = state.selectedId === spec.id;
  const inTrial = state.trial && (state.trial.aId === spec.id || state.trial.bId === spec.id);

  const g = svgEl('g');
  g.style.cursor = 'grab';
  setAttrs(g, { 'data-fragment': spec.id });

  const rect = svgEl('rect');
  setAttrs(rect, {
    x: p0.x,
    y: p0.y,
    width: size.x * CELL,
    height: size.y * CELL,
    rx: 6,
    fill: `${color}1f`,
    stroke: inTrial ? '#0f172a' : color,
    'stroke-width': selected ? 3.5 : 2,
  });
  g.appendChild(rect);

  // 标签与旋转角度
  const label = svgEl('text');
  setAttrs(label, { x: p0.x + 8, y: p0.y + 18, 'font-size': 14, 'font-weight': 700, fill: '#0f172a' });
  label.textContent = `${spec.label} · ${spec.width}×${spec.height} · 转${pose.rotation * 90}°`;
  g.appendChild(label);

  // 四条边：缺口、记号、可点热区
  (Object.keys(spec.edges) as SideId[]).forEach((side) => {
    const edge = spec.edges[side];
    const lg = localEdge(side, spec.width, spec.height);
    // 缺口（未知区）画红色斜纹
    for (const gap of edge.gaps) {
      const h1 = { x: lg.head.x + lg.tangent.x * gap.from, y: lg.head.y + lg.tangent.y * gap.from };
      const h2 = { x: lg.head.x + lg.tangent.x * gap.to, y: lg.head.y + lg.tangent.y * gap.to };
      const c1 = toPx(pose.originX + h1.x, pose.originY + h1.y);
      const c2 = toPx(pose.originX + h2.x, pose.originY + h2.y);
      const gapLine = svgEl('line');
      setAttrs(gapLine, {
        x1: c1.x,
        y1: c1.y,
        x2: c2.x,
        y2: c2.y,
        stroke: '#ef4444',
        'stroke-width': 9,
        'stroke-linecap': 'butt',
        opacity: 0.35,
      });
      g.appendChild(gapLine);
    }
    // 记号：从边向内的三角
    for (const m of edge.marks) {
      const hp = { x: lg.head.x + lg.tangent.x * m, y: lg.head.y + lg.tangent.y * m };
      const tip = { x: hp.x + lg.normal.x * 0.55, y: hp.y + lg.normal.y * 0.55 };
      const t1 = { x: hp.x + lg.tangent.x * 0.22 - lg.normal.x * 0.08, y: hp.y + lg.tangent.y * 0.22 - lg.normal.y * 0.08 };
      const t2 = { x: hp.x - lg.tangent.x * 0.22 - lg.normal.x * 0.08, y: hp.y - lg.tangent.y * 0.22 - lg.normal.y * 0.08 };
      const cTip = toPx(pose.originX + tip.x, pose.originY + tip.y);
      const c1 = toPx(pose.originX + t1.x, pose.originY + t1.y);
      const c2 = toPx(pose.originX + t2.x, pose.originY + t2.y);
      const tri = svgEl('polygon');
      setAttrs(tri, {
        points: `${cTip.x},${cTip.y} ${c1.x},${c1.y} ${c2.x},${c2.y}`,
        fill: color,
        stroke: '#0f172a',
        'stroke-width': 0.6,
      });
      g.appendChild(tri);
    }
    // 边头标记（小圆点，帮助辨认“从边头量起”）
    const hc = toPx(pose.originX + lg.head.x, pose.originY + lg.head.y);
    const dot = svgEl('circle');
    setAttrs(dot, { cx: hc.x, cy: hc.y, r: 3.2, fill: '#0f172a' });
    g.appendChild(dot);

    // 点击热区
    const hEnd = {
      x: lg.head.x + lg.tangent.x * edge.length,
      y: lg.head.y + lg.tangent.y * edge.length,
    };
    const hot1 = toPx(pose.originX + lg.head.x, pose.originY + lg.head.y);
    const hot2 = toPx(pose.originX + hEnd.x, pose.originY + hEnd.y);
    const hot = svgEl('line');
    setAttrs(hot, {
      x1: hot1.x,
      y1: hot1.y,
      x2: hot2.x,
      y2: hot2.y,
      stroke: 'transparent',
      'stroke-width': 18,
    });
    hot.style.cursor = 'pointer';
    hot.addEventListener('click', (ev) => {
      ev.stopPropagation();
      callbacks.onPickEdge(spec.id, side);
    });
    g.appendChild(hot);
  });

  // 拖动
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  g.addEventListener('pointerdown', (ev) => {
    dragging = true;
    lastX = ev.clientX;
    lastY = ev.clientY;
    g.setPointerCapture(ev.pointerId);
    g.style.cursor = 'grabbing';
    callbacks.onSelect(spec.id);
  });
  g.addEventListener('pointermove', (ev) => {
    if (!dragging) return;
    const dxPx = ev.clientX - lastX;
    const dyPx = ev.clientY - lastY;
    lastX = ev.clientX;
    lastY = ev.clientY;
    // 吸附到整格
    const dx = Math.round(dxPx / CELL);
    const dy = Math.round(dyPx / CELL);
    if (dx !== 0 || dy !== 0) callbacks.onDrag(spec.id, dx, dy);
  });
  g.addEventListener('pointerup', (ev) => {
    dragging = false;
    g.style.cursor = 'grab';
    try {
      g.releasePointerCapture(ev.pointerId);
    } catch {
      /* 忽略 */
    }
  });

  svg.appendChild(g);
}

function renderTrialOverlay(svg: SVGSVGElement, state: AppState): void {
  const trial = state.trial!;
  const fa = state.fragments.find((f) => f.spec.id === trial.aId)!;
  const fb = state.fragments.find((f) => f.spec.id === trial.bId)!;
  const ea = worldEdgeGeom(fa, trial.sideA);
  const start = toPx(ea.head.x, ea.head.y);
  const end = toPx(ea.head.x + ea.tangent.x * ea.length, ea.head.y + ea.tangent.y * ea.length);

  // 接缝高亮带
  const band = svgEl('line');
  setAttrs(band, {
    x1: start.x,
    y1: start.y,
    x2: end.x,
    y2: end.y,
    stroke: trial.rotationMatches ? '#0ea5e9' : '#94a3b8',
    'stroke-width': 10,
    opacity: 0.25,
    'stroke-linecap': 'round',
  });
  svg.appendChild(band);

  // 逐点核对记号
  for (const p of trial.analysis.points) {
    const c = toPx(ea.head.x + ea.tangent.x * p.s, ea.head.y + ea.tangent.y * p.s);
    const ring = svgEl('circle');
    setAttrs(ring, {
      cx: c.x,
      cy: c.y,
      r: 10,
      fill: 'white',
      stroke: VERDICT_COLOR[p.verdict],
      'stroke-width': 2.5,
    });
    svg.appendChild(ring);
    const t = svgEl('text');
    setAttrs(t, {
      x: c.x,
      y: c.y + 4,
      'text-anchor': 'middle',
      'font-size': 11,
      'font-weight': 700,
      fill: VERDICT_COLOR[p.verdict],
    });
    t.textContent = p.verdict === 'aligned' ? '✓' : p.verdict === 'contradiction' ? '✗' : '?';
    svg.appendChild(t);
  }

  // 未覆盖段：沿 A 边，超出 B 覆盖范围的部分画橙色括号
  const lb = fb.spec.edges[trial.sideB].length;
  const coverStart = trial.actualOffset;
  const coverEnd = trial.actualOffset + lb;
  const uncoveredSegments: [number, number][] = [];
  if (coverStart > 0) uncoveredSegments.push([0, Math.min(coverStart, ea.length)]);
  if (coverEnd < ea.length) uncoveredSegments.push([Math.max(0, coverEnd), ea.length]);
  for (const [s1, s2] of uncoveredSegments) {
    if (s2 <= s1) continue;
    const a = toPx(ea.head.x + ea.tangent.x * s1, ea.head.y + ea.tangent.y * s1);
    const b = toPx(ea.head.x + ea.tangent.x * s2, ea.head.y + ea.tangent.y * s2);
    const u = svgEl('line');
    setAttrs(u, { x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke: '#f97316', 'stroke-width': 4, 'stroke-dasharray': '5 4' });
    svg.appendChild(u);
  }
}
