/**
 * 应用主控：状态、交互与面板。
 * 几何判定全部来自 geometry/visibility/legibility/route，本文件只编排。
 */

import {
  BOARDS,
  BOOTHS,
  FIXED_POINTS,
  ROUTE,
  RULE_NOTES,
} from './scenario';
import { Board, Booth, RouteNode, Vec, dist, v } from './geometry';
import { evaluateAt, LegibilitySnapshot } from './legibility';
import {
  analyzeRoute,
  createCache,
  configSignature,
  insertNode,
  moveNode,
  removeNode,
  RouteAnalysisCache,
} from './route';
import {
  fitTransform,
  render,
  screenToWorld,
  ViewTransform,
  worldToScreen,
} from './render';

interface AppState {
  boards: Board[];
  booths: Booth[];
  route: RouteNode[];
  observer: Vec | null;
  /** 单步观察点所在走线采样下标；null 表示自由/固定点模式 */
  stepIndex: number | null;
  selectedBoardId: string | null;
}

const SVG_W = 1080;
const SVG_H = 720;

const state: AppState = {
  boards: BOARDS,
  booths: BOOTHS,
  route: ROUTE.map((n) => ({ ...n })),
  observer: { ...FIXED_POINTS[0].pos },
  stepIndex: null,
  selectedBoardId: null,
};

let cache: RouteAnalysisCache = createCache(configSignature(state.boards, state.booths));
let transform: ViewTransform;
let svg: SVGSVGElement;
let analysis = recomputeRoute();

function worldBounds() {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const b of state.boards) xs.push(b.a.x, b.b.x), ys.push(b.a.y, b.b.y);
  for (const z of state.booths) xs.push(z.center.x), ys.push(z.center.y);
  for (const n of state.route) xs.push(n.pos.x), ys.push(n.pos.y);
  if (state.observer) xs.push(state.observer.x), ys.push(state.observer.y);
  return {
    minX: Math.min(...xs) - 150,
    maxX: Math.max(...xs) + 150,
    minY: Math.min(...ys) - 150,
    maxY: Math.max(...ys) + 150,
  };
}

function recomputeRoute() {
  const out = analyzeRoute(state.route, state.boards, state.booths, cache);
  cache = out.cache;
  return out.analysis;
}

function currentSnapshot(): LegibilitySnapshot | null {
  if (!state.observer) return null;
  return evaluateAt(state.observer, state.boards, state.booths);
}

function draw(): void {
  transform = fitTransform(worldBounds(), SVG_W, SVG_H);
  render(svg, {
    boards: state.boards,
    booths: state.booths,
    route: state.route,
    analysis,
    snapshot: currentSnapshot(),
    observer: state.observer,
    transform,
    selection: { boardId: state.selectedBoardId },
  });
  renderPanel();
}

function fmt(x: number, digits = 1): string {
  return x.toFixed(digits);
}

function renderPanel(): void {
  const panel = document.getElementById('panel')!;
  const snap = currentSnapshot();
  const rows = snap
    ? snap.results.map((r) => {
        const board = state.boards.find((b) => b.id === r.boardId)!;
        const routeRes = analysis.perBoard.find((x) => x.boardId === r.boardId);
        const status = !r.frontSide
          ? '<span class="tag tag-back">背面</span>'
          : r.readable
            ? '<span class="tag tag-ok">可读</span>'
            : '<span class="tag tag-no">不可读</span>';
        const segDetail = r.readableSegments
          .map((s) => `t[${fmt(s.lo, 3)}→${fmt(s.hi, 3)}] ≈${fmt(s.lengthCm)}cm`)
          .join('<br>') || '—';
        return `
        <div class="board-row ${state.selectedBoardId === r.boardId ? 'selected' : ''}" data-board="${r.boardId}">
          <div class="board-head">
            <strong>${board.label}</strong> ${status}
          </div>
          <div class="board-meta">
            当前点：最近距离 ${fmt(r.nearestDistanceCm)}cm · 斜视角 ${fmt(r.nearestAngleDeg)}°<br>
            可读板段：${segDetail}<br>
            可读合计：${fmt(r.readableLengthCm)}cm
            ${
              routeRes?.firstSeen
                ? `<br>走线首见：s=${fmt(routeRes.firstSeen.s)}cm (${fmt(routeRes.firstSeen.pos.x)}, ${fmt(routeRes.firstSeen.pos.y)})`
                : '<br>走线首见：全程不可读'
            }
          </div>
        </div>`;
      })
    .join('')
    : '<p>无观察点</p>';
  panel.innerHTML = rows;

  panel.querySelectorAll<HTMLElement>('.board-row').forEach((row) => {
    row.addEventListener('click', () => {
      const id = row.dataset.board!;
      state.selectedBoardId = state.selectedBoardId === id ? null : id;
      draw();
    });
  });

  const pos = document.getElementById('observer-pos')!;
  pos.textContent = state.observer
    ? `观察点世界坐标：(${fmt(state.observer.x)}, ${fmt(state.observer.y)}) cm`
    : '观察点世界坐标：未放置';
}

// ---------------- 固定观察点 ----------------

function setupFixedPoints(): void {
  const wrap = document.getElementById('fixed-points')!;
  wrap.innerHTML = FIXED_POINTS.map(
    (p) => `<button class="btn point-btn" data-id="${p.id}" title="${p.expectation}">${p.label}</button>`,
  ).join('');
  wrap.querySelectorAll<HTMLButtonElement>('.point-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = FIXED_POINTS.find((x) => x.id === btn.dataset.id)!;
      state.observer = { ...p.pos };
      state.stepIndex = null;
      document.getElementById('expectation')!.textContent = p.expectation;
      draw();
    });
  });
}

// ---------------- 单步观察点（沿走线） ----------------

function stepObserver(delta: number): void {
  analysis = recomputeRoute();
  const n = analysis.samples.length;
  if (n === 0) return;
  if (state.stepIndex === null) {
    // 从当前自由点进入步进模式：吸附到最近采样点
    if (!state.observer) state.stepIndex = 0;
    else {
      let best = 0;
      let bestD = Infinity;
      analysis.samples.forEach((sm, i) => {
        const d = dist(sm.pos, state.observer!);
        if (d < bestD) (bestD = d), (best = i);
      });
      state.stepIndex = best;
    }
  } else {
    state.stepIndex = Math.max(0, Math.min(n - 1, state.stepIndex + delta));
  }
  state.observer = { ...analysis.samples[state.stepIndex].pos };
  document.getElementById('expectation')!.textContent =
    `单步模式：采样点 ${state.stepIndex + 1}/${n}，s=${fmt(analysis.samples[state.stepIndex].s)}cm`;
  draw();
}

// ---------------- 走线编辑（拖拽拐点 / 双击加拐点） ----------------

let dragging: { nodeId: string } | null = null;

function svgPoint(evt: MouseEvent): Vec {
  const rect = svg.getBoundingClientRect();
  return screenToWorld(
    v(
      ((evt.clientX - rect.left) / rect.width) * SVG_W,
      ((evt.clientY - rect.top) / rect.height) * SVG_H,
    ),
    transform,
  );
}

function hitNode(world: Vec): RouteNode | null {
  for (const n of state.route) {
    const s = worldToScreen(n.pos, transform);
    const w = worldToScreen(world, transform);
    if (Math.hypot(s.x - w.x, s.y - w.y) <= 9) return n;
  }
  return null;
}

function setupRouteEditing(): void {
  svg.addEventListener('mousedown', (evt) => {
    const world = svgPoint(evt);
    const node = hitNode(world);
    if (node) dragging = { nodeId: node.id };
  });
  window.addEventListener('mousemove', (evt) => {
    if (!dragging) return;
    const world = svgPoint(evt);
    state.route = moveNode(state.route, dragging.nodeId, world);
    analysis = recomputeRoute();
    draw();
  });
  window.addEventListener('mouseup', () => {
    dragging = null;
  });
  svg.addEventListener('dblclick', (evt) => {
    const world = svgPoint(evt);
    // 找最近段，在投影比例处插入新拐点
    let bestSeg = -1;
    let bestT = 0;
    let bestD = Infinity;
    for (let i = 0; i < state.route.length - 1; i++) {
      const a = state.route[i].pos;
      const b = state.route[i + 1].pos;
      const abx = b.x - a.x;
      const aby = b.y - a.y;
      const len2 = abx * abx + aby * aby;
      const t = Math.max(0, Math.min(1, ((world.x - a.x) * abx + (world.y - a.y) * aby) / len2));
      const proj = v(a.x + abx * t, a.y + aby * t);
      const d = dist(proj, world);
      if (d < bestD) (bestD = d), (bestSeg = i), (bestT = t);
    }
    if (bestSeg >= 0 && bestD < 60) {
      state.route = insertNode(state.route, bestSeg, bestT, `n${Date.now()}`);
      analysis = recomputeRoute();
      draw();
    }
  });
}

function setupButtons(): void {
  document.getElementById('step-prev')!.addEventListener('click', () => stepObserver(-1));
  document.getElementById('step-next')!.addEventListener('click', () => stepObserver(1));
  document.getElementById('reset-route')!.addEventListener('click', () => {
    state.route = ROUTE.map((n) => ({ ...n }));
    state.stepIndex = null;
    analysis = recomputeRoute();
    draw();
  });
  document.getElementById('delete-node')!.addEventListener('click', () => {
    if (state.stepIndex !== null) return;
    if (!state.observer) return;
    const node = hitNode(state.observer);
    if (node) {
      state.route = removeNode(state.route, node.id);
      analysis = recomputeRoute();
      draw();
    }
  });
}

function setupRules(): void {
  const ul = document.getElementById('rules')!;
  ul.innerHTML = RULE_NOTES.map((t) => `<li>${t}</li>`).join('');
}

export function init(): void {
  svg = document.getElementById('plan') as unknown as SVGSVGElement;
  svg.setAttribute('viewBox', `0 0 ${SVG_W} ${SVG_H}`);
  setupRules();
  setupFixedPoints();
  setupRouteEditing();
  setupButtons();
  document.getElementById('expectation')!.textContent = FIXED_POINTS[0].expectation;
  draw();
}
