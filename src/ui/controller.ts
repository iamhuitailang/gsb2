// Canvas 指针交互：
// - pan 工具/中键/空格：拖平移，滚轮以指针为中心等比缩放视口
// - pair 工具：点特征建立/补齐对应；拖动已有对应点按格微调
// - free 工具：在任意一张图上画自由线，存世界坐标
// - guide 工具：先点特征锚点，再点自由端，生成引导线

import type { AppState } from './state.ts';
import { getState, nextCorrId, nextGuideId, nextStrokeId, update } from './state.ts';
import type { Viewport } from './viewport.ts';
import { panBy, toLocal, zoomAt } from './viewport.ts';
import { featureLocalPosition } from '../geometry/types.ts';
import type { Vec2 } from '../geometry/transform.ts';
import { dist } from '../geometry/transform.ts';
import { sheetLocalToWorld } from './selectors.ts';

type WhichCanvas = 'A' | 'B' | 'overlay' | 'world';

interface DragState {
  canvas: WhichCanvas;
  mode: 'pan' | 'move-point' | 'draw-free' | 'guide-anchor' | 'guide-end';
  lastX: number;
  lastY: number;
  corrId?: string;
  side?: 'A' | 'B';
  guideStart?: { sheet: 'A' | 'B'; featureId: string | null; local: Vec2 };
}

let drag: DragState | null = null;
const spaceDown = { value: false };

function vpOf(s: AppState, which: WhichCanvas): Viewport {
  switch (which) {
    case 'A':
      return s.vpA;
    case 'B':
      return s.vpB;
    case 'overlay':
      return s.vpOverlay;
    case 'world':
      return s.vpWorld;
  }
}

function setVp(s: AppState, which: WhichCanvas, vp: Viewport): void {
  if (which === 'A') s.vpA = vp;
  else if (which === 'B') s.vpB = vp;
  else if (which === 'overlay') s.vpOverlay = vp;
  else s.vpWorld = vp;
}

export function attachCanvas(canvas: HTMLCanvasElement, which: WhichCanvas): void {
  canvas.addEventListener('pointerdown', (e) => onDown(e, which));
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  canvas.addEventListener('wheel', (e) => onWheel(e, which), { passive: false });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
}

export function bindSpaceKey(): void {
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !spaceDown.value) {
      spaceDown.value = true;
      document.body.style.cursor = 'grab';
    }
    if (e.code === 'Escape') {
      update((s) => {
        s.pendingCorrId = null;
        s.pendingSide = null;
        s.drawingStroke = null;
        s.drawingGuide = null;
      });
    }
  });
  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') {
      spaceDown.value = false;
      document.body.style.cursor = '';
    }
  });
}

function onWheel(e: WheelEvent, which: WhichCanvas): void {
  e.preventDefault();
  const rect = (e.currentTarget as HTMLCanvasElement).getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;
  update((s) => {
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    setVp(s, which, zoomAt(vpOf(s, which), factor, sx, sy));
  });
}

function onDown(e: PointerEvent, which: WhichCanvas): void {
  const s = getState();
  const canvas = e.currentTarget as HTMLCanvasElement;
  const rect = canvas.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;
  (e.target as Element).setPointerCapture?.(e.pointerId);

  if (e.button === 1 || spaceDown.value || s.tool === 'pan') {
    drag = { canvas: which, mode: 'pan', lastX: sx, lastY: sy };
    return;
  }

  if (which === 'A' || which === 'B') {
    const side = which;
    const sheet = side === 'A' ? s.sheetA : s.sheetB;
    const local = toLocal(vpOf(s, which), sx, sy);

    if (s.tool === 'pair') {
      const hit = hitCorrespondence(s, side, local, PICK_RADIUS / vpOf(s, which).scale);
      if (hit) {
        drag = { canvas: which, mode: 'move-point', lastX: sx, lastY: sy, corrId: hit, side };
        update((st) => {
          st.selectedCorrId = hit;
        });
        return;
      }
      const feature = hitFeature(sheet, local, PICK_RADIUS / vpOf(s, which).scale);
      if (feature) {
        assignFeature(side, feature.id);
        return;
      }
    }

    if (s.tool === 'free') {
      const world = sheetLocalToWorld(s, side, local);
      drag = { canvas: which, mode: 'draw-free', lastX: sx, lastY: sy, side };
      update((st) => {
        st.drawingStroke = [world];
      });
      return;
    }

    if (s.tool === 'guide') {
      const feature = hitFeature(sheet, local, PICK_RADIUS / vpOf(s, which).scale);
      const anchorLocal = feature
        ? featureLocalPosition(sheet, feature.id)!
        : local;
      drag = {
        canvas: which,
        mode: 'guide-anchor',
        lastX: sx,
        lastY: sy,
        side,
        guideStart: { sheet: side, featureId: feature?.id ?? null, local: anchorLocal },
      };
      update((st) => {
        st.drawingGuide = { sheet: side, featureId: feature?.id ?? null, local: anchorLocal };
      });
    }
  }
}

function onMove(e: PointerEvent): void {
  if (!drag) return;
  const d = drag;
  const s = getState();
  const canvas = document.querySelector<HTMLCanvasElement>(`[data-canvas="${d.canvas}"]`);
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;
  const dx = sx - d.lastX;
  const dy = sy - d.lastY;
  d.lastX = sx;
  d.lastY = sy;

  if (d.mode === 'pan') {
    update((st) => setVp(st, d.canvas, panBy(vpOf(st, d.canvas), dx, dy)));
    return;
  }

  const vp = vpOf(s, d.canvas);
  const local = toLocal(vp, sx, sy);

  if (d.mode === 'move-point' && d.corrId && d.side) {
    const sheet = d.side === 'A' ? s.sheetA : s.sheetB;
    const grid = sheet.gridSize;
    const side = d.side;
    const corrId = d.corrId;
    update((st) => {
      const corr = st.correspondences.find((c) => c.id === corrId);
      if (!corr) return;
      const featureId = side === 'A' ? corr.featureA : corr.featureB;
      const base = featureLocalPosition(sheet, featureId);
      if (!base) return;
      const gx = Math.round((local.x - base.x) / grid) * grid;
      const gy = Math.round((local.y - base.y) / grid) * grid;
      if (side === 'A') corr.nudgeA = { x: gx, y: gy };
      else corr.nudgeB = { x: gx, y: gy };
    });
  }

  if (d.mode === 'draw-free' && d.side) {
    const world = sheetLocalToWorld(s, d.side, local);
    update((st) => {
      if (!st.drawingStroke) st.drawingStroke = [];
      const last = st.drawingStroke[st.drawingStroke.length - 1];
      if (!last || dist(last, world) > 2) st.drawingStroke.push(world);
    });
  }
}

function onUp(e: PointerEvent): void {
  if (!drag) return;
  const d = drag;
  const s = getState();
  if (d.mode === 'draw-free') {
    update((st) => {
      if (st.drawingStroke && st.drawingStroke.length >= 2) {
        st.freeStrokes.push({
          id: nextStrokeId(),
          points: st.drawingStroke,
          color: COLOR_FREE,
          width: 2,
        });
      }
      st.drawingStroke = null;
    });
  }
  if (d.mode === 'guide-anchor' && d.guideStart) {
    const canvas = document.querySelector<HTMLCanvasElement>(`[data-canvas="${d.canvas}"]`);
    const rect = canvas!.getBoundingClientRect();
    const local = toLocal(vpOf(s, d.canvas), e.clientX - rect.left, e.clientY - rect.top);
    const freeEnd = sheetLocalToWorld(s, d.guideStart.sheet, local);
    const start = d.guideStart;
    update((st) => {
      st.guideLines.push({
        id: nextGuideId(),
        anchorSheet: start.sheet,
        anchorFeatureId: start.featureId,
        anchorLocal: start.local,
        freeEnd,
        color: '#b45309',
      });
      st.drawingGuide = null;
    });
  }
  drag = null;
}

const COLOR_FREE = '#7c3aed';
const PICK_RADIUS = 14;

function hitFeature(
  sheet: AppState['sheetA'],
  local: Vec2,
  radius: number,
): AppState['sheetA']['features'][number] | null {
  let best: { f: AppState['sheetA']['features'][number]; d: number } | null = null;
  for (const f of sheet.features) {
    const p = featureLocalPosition(sheet, f.id);
    if (!p) continue;
    const d = dist(p, local);
    if (d < radius && (!best || d < best.d)) best = { f, d };
  }
  return best?.f ?? null;
}

function hitCorrespondence(s: AppState, side: 'A' | 'B', local: Vec2, radius: number): string | null {
  const sheet = side === 'A' ? s.sheetA : s.sheetB;
  for (const c of s.correspondences) {
    const featureId = side === 'A' ? c.featureA : c.featureB;
    if (!featureId) continue;
    const base = featureLocalPosition(sheet, featureId);
    if (!base) continue;
    const nudge = side === 'A' ? c.nudgeA : c.nudgeB;
    const p = { x: base.x + nudge.x, y: base.y + nudge.y };
    if (dist(p, local) <= radius) return c.id;
  }
  return null;
}

/**
 * 点选特征的配对逻辑：
 * - 若侧栏有待定行，补到该行；否则若点到已属于某行的特征则选中该行；
 * - 否则新建一行并等待另一侧。
 */
function assignFeature(side: 'A' | 'B', featureId: string): void {
  update((st) => {
    const owner = st.correspondences.find((c) =>
      side === 'A' ? c.featureA === featureId : c.featureB === featureId,
    );
    if (st.pendingCorrId) {
      const corr = st.correspondences.find((c) => c.id === st.pendingCorrId);
      if (corr) {
        if (side === 'A') corr.featureA = featureId;
        else corr.featureB = featureId;
        st.pendingCorrId = null;
        st.pendingSide = null;
        st.selectedCorrId = corr.id;
        return;
      }
    }
    if (owner) {
      st.selectedCorrId = owner.id;
      return;
    }
    const id = nextCorrId();
    st.correspondences.push({
      id,
      featureA: side === 'A' ? featureId : null,
      featureB: side === 'B' ? featureId : null,
      nudgeA: { x: 0, y: 0 },
      nudgeB: { x: 0, y: 0 },
      enabled: true,
    });
    st.pendingCorrId = id;
    st.pendingSide = side;
    st.selectedCorrId = id;
  });
}
