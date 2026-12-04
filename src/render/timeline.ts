import type { Scene } from '../types';
import { prepareCtx } from './common';

const ROW_H = 22;
const TOP_PAD = 22;
const SIDE_PAD = 92;

interface TimelineGeometry {
  width: number;
  height: number;
  left: number;
  right: number;
}

function geometry(canvas: HTMLCanvasElement, scene: Scene): TimelineGeometry {
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(50, rect.width);
  const height = TOP_PAD + scene.pieces.length * ROW_H + 10;
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }
  return { width, height, left: SIDE_PAD, right: width - 16 };
}

export function timelineCssHeight(canvas: HTMLCanvasElement, scene: Scene): number {
  return geometry(canvas, scene).height;
}

function beatToX(g: TimelineGeometry, totalBeats: number, beat: number): number {
  return g.left + (beat / totalBeats) * (g.right - g.left);
}

export function xToBeat(canvas: HTMLCanvasElement, scene: Scene, x: number): number {
  const g = geometry(canvas, scene);
  const t = ((x - g.left) / (g.right - g.left)) * scene.totalBeats;
  return Math.max(0, Math.min(scene.totalBeats, t));
}

export function drawTimeline(canvas: HTMLCanvasElement, scene: Scene, time: number, selectedId: string | null): void {
  const ctx = prepareCtx(canvas);
  const g = geometry(canvas, scene);
  ctx.clearRect(0, 0, g.width, g.height);

  // 拍网格
  ctx.strokeStyle = '#263145';
  ctx.fillStyle = '#8fa3c2';
  ctx.lineWidth = 1;
  ctx.font = '10px sans-serif';
  for (let b = 0; b <= scene.totalBeats; b++) {
    const x = beatToX(g, scene.totalBeats, b);
    ctx.beginPath();
    ctx.moveTo(x, TOP_PAD - 6);
    ctx.lineTo(x, g.height - 8);
    ctx.stroke();
    ctx.fillText(String(b), x - 3, TOP_PAD - 9);
  }

  // 每个片一行
  scene.pieces.forEach((p, row) => {
    const y = TOP_PAD + row * ROW_H + ROW_H / 2;
    ctx.fillStyle = p.id === selectedId ? '#dbe4f3' : '#8fa3c2';
    ctx.font = '11px sans-serif';
    ctx.fillText(truncate(p.name, 11), 8, y + 4);

    // 过渡方式线段
    ctx.strokeStyle = p.interp === 'step' ? '#9b8bd6' : '#4a6a8f';
    ctx.lineWidth = 2;
    ctx.setLineDash(p.interp === 'step' ? [5, 4] : []);
    const kf = p.keyframes;
    for (let i = 0; i < kf.length - 1; i++) {
      const x1 = beatToX(g, scene.totalBeats, kf[i].beat);
      const x2 = beatToX(g, scene.totalBeats, kf[i + 1].beat);
      ctx.beginPath();
      ctx.moveTo(x1, y);
      ctx.lineTo(x2, y);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // 关键帧菱形
    for (const k of kf) {
      const x = beatToX(g, scene.totalBeats, k.beat);
      ctx.fillStyle = p.hidden ? '#5b6b85' : p.color;
      ctx.beginPath();
      ctx.moveTo(x, y - 6);
      ctx.lineTo(x + 6, y);
      ctx.lineTo(x, y + 6);
      ctx.lineTo(x - 6, y);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = p.id === selectedId ? '#ffffff' : 'rgba(15,23,38,0.6)';
      ctx.lineWidth = p.id === selectedId ? 2 : 1;
      ctx.stroke();
    }
  });

  // 播放头
  const hx = beatToX(g, scene.totalBeats, time);
  ctx.strokeStyle = '#00b4d8';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(hx, TOP_PAD - 12);
  ctx.lineTo(hx, g.height - 6);
  ctx.stroke();
  ctx.fillStyle = '#00b4d8';
  ctx.beginPath();
  ctx.moveTo(hx, TOP_PAD - 12);
  ctx.lineTo(hx - 5, TOP_PAD - 19);
  ctx.lineTo(hx + 5, TOP_PAD - 19);
  ctx.closePath();
  ctx.fill();
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n) + '…' : s;
}

export interface TimelineHit {
  type: 'keyframe' | 'row' | 'empty';
  pieceId?: string;
  beat?: number;
}

/** 时间格命中：8px 内的关键帧优先，否则返回所在行/空白（用于 seek）。 */
export function hitTestTimeline(canvas: HTMLCanvasElement, scene: Scene, x: number, y: number): TimelineHit {
  const g = geometry(canvas, scene);
  let best: TimelineHit | null = null;
  let bestD = 9;
  scene.pieces.forEach((p, row) => {
    const cy = TOP_PAD + row * ROW_H + ROW_H / 2;
    for (const k of p.keyframes) {
      const kx = beatToX(g, scene.totalBeats, k.beat);
      const d = Math.hypot(x - kx, y - cy);
      if (d < bestD) {
        bestD = d;
        best = { type: 'keyframe', pieceId: p.id, beat: k.beat };
      }
    }
  });
  if (best) return best;

  const row = Math.floor((y - TOP_PAD) / ROW_H);
  if (row >= 0 && row < scene.pieces.length) {
    return { type: 'row', pieceId: scene.pieces[row].id, beat: xToBeat(canvas, scene, x) };
  }
  return { type: 'empty', beat: xToBeat(canvas, scene, x) };
}
