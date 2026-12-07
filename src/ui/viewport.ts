// 视口：局部/世界坐标与 Canvas 屏幕像素之间的平移、等比缩放映射。
// 视口只负责“怎么看”，底稿位姿（数据坐标里的平移/转向/缩放）是另一层。

import type { Vec2 } from '../geometry/transform.ts';

export interface Viewport {
  /** 屏幕像素对应的局部坐标单位比例（zoom） */
  scale: number;
  /** 局部坐标原点在屏幕上的像素位置 */
  offsetX: number;
  offsetY: number;
}

export function createViewport(canvasW: number, canvasH: number, contentW: number, contentH: number): Viewport {
  const scale = Math.min(canvasW / (contentW + 80), canvasH / (contentH + 80));
  return {
    scale,
    offsetX: (canvasW - contentW * scale) / 2,
    offsetY: (canvasH - contentH * scale) / 2,
  };
}

export function toScreen(vp: Viewport, p: Vec2): Vec2 {
  return { x: p.x * vp.scale + vp.offsetX, y: p.y * vp.scale + vp.offsetY };
}

export function toLocal(vp: Viewport, px: number, py: number): Vec2 {
  return { x: (px - vp.offsetX) / vp.scale, y: (py - vp.offsetY) / vp.scale };
}

export function zoomAt(vp: Viewport, factor: number, screenX: number, screenY: number): Viewport {
  const before = toLocal(vp, screenX, screenY);
  const scale = clamp(vp.scale * factor, 0.05, 40);
  return {
    scale,
    offsetX: screenX - before.x * scale,
    offsetY: screenY - before.y * scale,
  };
}

export function panBy(vp: Viewport, dxPx: number, dyPx: number): Viewport {
  return { ...vp, offsetX: vp.offsetX + dxPx, offsetY: vp.offsetY + dyPx };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
