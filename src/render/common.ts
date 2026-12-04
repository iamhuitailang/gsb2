/** Canvas 高清适配与世界坐标↔画布坐标变换。 */

export interface Transform {
  /** 世界坐标范围。 */
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  /** 画布 CSS 像素尺寸。 */
  cssWidth: number;
  cssHeight: number;
  dpr: number;
  pad: number;
}

export function makeTransform(
  canvas: HTMLCanvasElement,
  worldWidth: number,
  worldHeight: number,
  pad = 18,
  minX = -worldWidth / 2,
  minY = -worldHeight / 2,
): Transform {
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const cssWidth = Math.max(50, rect.width);
  const cssHeight = Math.max(50, rect.height);
  if (canvas.width !== Math.round(cssWidth * dpr) || canvas.height !== Math.round(cssHeight * dpr)) {
    canvas.width = Math.round(cssWidth * dpr);
    canvas.height = Math.round(cssHeight * dpr);
  }
  return {
    minX,
    maxX: minX + worldWidth,
    minY,
    maxY: minY + worldHeight,
    cssWidth,
    cssHeight,
    dpr,
    pad,
  };
}

function scaleOf(t: Transform): number {
  const sx = (t.cssWidth - t.pad * 2) / (t.maxX - t.minX);
  const sy = (t.cssHeight - t.pad * 2) / (t.maxY - t.minY);
  return Math.min(sx, sy);
}

function offsetOf(t: Transform, s: number): { ox: number; oy: number } {
  return {
    ox: (t.cssWidth - (t.maxX - t.minX) * s) / 2,
    oy: (t.cssHeight - (t.maxY - t.minY) * s) / 2,
  };
}

/** 世界 (wx,wy) → 画布像素 (px,py)，y 轴向上为正。 */
export function worldToPx(t: Transform, wx: number, wy: number): { x: number; y: number } {
  const s = scaleOf(t);
  const { ox, oy } = offsetOf(t, s);
  return {
    x: ox + (wx - t.minX) * s,
    y: t.cssHeight - oy - (wy - t.minY) * s,
  };
}

/** 画布像素 → 世界坐标。 */
export function pxToWorld(t: Transform, px: number, py: number): { x: number; y: number } {
  const s = scaleOf(t);
  const { ox, oy } = offsetOf(t, s);
  return {
    x: t.minX + (px - ox) / s,
    y: t.minY + (t.cssHeight - py - oy) / s,
  };
}

export function prepareCtx(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d')!;
  const dpr = window.devicePixelRatio || 1;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

export function polygonPath(ctx: CanvasRenderingContext2D, pts: Array<{ x: number; y: number }>): void {
  if (pts.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.closePath();
}

export function centroid(pts: Array<{ x: number; y: number }>): { x: number; y: number } {
  let x = 0;
  let y = 0;
  for (const p of pts) {
    x += p.x;
    y += p.y;
  }
  return { x: x / pts.length, y: y / pts.length };
}
