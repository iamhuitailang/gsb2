// 小图形与参考线的纯绘制函数。入参 ctx 已处于目标坐标系（局部或世界），
// 因此同一套函数既能画单图、叠图，也能画离屏导出。

import type { BaseShape, Feature } from '../../geometry/types.ts';
import type { Rect } from '../../geometry/clip.ts';
import { clipPolyline } from '../../geometry/clip.ts';
import type { Vec2 } from '../../geometry/transform.ts';

export const COLORS = {
  grid: 'rgba(100,116,139,0.18)',
  paperFill: 'rgba(255,255,255,0.92)',
  paperEdge: '#94a3b8',
  cropEdge: '#475569',
  shapeStroke: '#334155',
  baseLine: '#64748b',
  overEdge: '#dc2626',
  feature: '#2563eb',
  featureAlt: '#0891b2',
  corrA: '#ea580c',
  corrB: '#7c3aed',
  free: '#7c3aed',
  guide: '#b45309',
  residual: '#dc2626',
  projected: '#16a34a',
  dangling: '#be123c',
};

export function drawGrid(ctx: CanvasRenderingContext2D, grid: number, w: number, h: number): void {
  ctx.save();
  ctx.strokeStyle = COLORS.grid;
  ctx.lineWidth = 1 / (ctx.getTransform().a || 1);
  ctx.beginPath();
  for (let x = 0; x <= w; x += grid) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
  }
  for (let y = 0; y <= h; y += grid) {
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
  }
  ctx.stroke();
  ctx.restore();
}

export function drawPaper(ctx: CanvasRenderingContext2D, w: number, h: number, crop: Rect): void {
  ctx.save();
  ctx.fillStyle = COLORS.paperFill;
  ctx.strokeStyle = COLORS.paperEdge;
  ctx.lineWidth = 1.5 / (ctx.getTransform().a || 1);
  ctx.fillRect(0, 0, w, h);
  ctx.strokeRect(0, 0, w, h);
  // 实际可见的裁切线
  ctx.strokeStyle = COLORS.cropEdge;
  ctx.setLineDash([8 / (ctx.getTransform().a || 1), 5 / (ctx.getTransform().a || 1)]);
  ctx.strokeRect(crop.x, crop.y, crop.w, crop.h);
  ctx.setLineDash([]);
  ctx.restore();
}

export function drawShape(ctx: CanvasRenderingContext2D, shape: BaseShape): void {
  const { center, radius } = shape;
  ctx.save();
  ctx.strokeStyle = COLORS.shapeStroke;
  ctx.lineWidth = 1.8 / (ctx.getTransform().a || 1);
  ctx.beginPath();
  switch (shape.kind) {
    case 'circle':
      ctx.arc(center.x, center.y, radius, 0, Math.PI * 2);
      break;
    case 'rect':
      ctx.rect(center.x - radius, center.y - radius, radius * 2, radius * 2);
      break;
    case 'diamond':
      ctx.moveTo(center.x, center.y - radius);
      ctx.lineTo(center.x + radius, center.y);
      ctx.lineTo(center.x, center.y + radius);
      ctx.lineTo(center.x - radius, center.y);
      ctx.closePath();
      break;
    case 'triangle':
      ctx.moveTo(center.x, center.y - radius);
      ctx.lineTo(center.x + radius * 0.95, center.y + radius * 0.8);
      ctx.lineTo(center.x - radius * 0.95, center.y + radius * 0.8);
      ctx.closePath();
      break;
    case 'cross': {
      const d = radius * 0.45;
      ctx.moveTo(center.x - radius, center.y - d);
      ctx.lineTo(center.x - d, center.y - d);
      ctx.lineTo(center.x - d, center.y - radius);
      ctx.lineTo(center.x + d, center.y - radius);
      ctx.lineTo(center.x + d, center.y - d);
      ctx.lineTo(center.x + radius, center.y - d);
      ctx.lineTo(center.x + radius, center.y + d);
      ctx.lineTo(center.x + d, center.y + d);
      ctx.lineTo(center.x + d, center.y + radius);
      ctx.lineTo(center.x - d, center.y + radius);
      ctx.lineTo(center.x - d, center.y + d);
      ctx.lineTo(center.x - radius, center.y + d);
      ctx.closePath();
      break;
    }
  }
  ctx.stroke();
  ctx.restore();
}

/**
 * 画印刷折线：裁剪框内保留实际可见部分（实线），出边处画红色虚线桩与超边标记。
 */
export function drawClippedPolyline(
  ctx: CanvasRenderingContext2D,
  points: Vec2[],
  crop: Rect,
): { overEdgePoints: Vec2[] } {
  const clipped = clipPolyline(points, crop);
  const unit = 1 / (ctx.getTransform().a || 1);
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // 框外部分：淡红虚线，提示“这条线本来更长”
  ctx.strokeStyle = 'rgba(220,38,38,0.35)';
  ctx.lineWidth = 1.2 * unit;
  ctx.setLineDash([6 * unit, 5 * unit]);
  strokePath(ctx, points);
  ctx.setLineDash([]);

  // 可见部分：实线
  ctx.strokeStyle = COLORS.baseLine;
  ctx.lineWidth = 2 * unit;
  for (const run of clipped.runs) strokePath(ctx, run.visible);

  // 超边标记：红色圆点 + 小十字
  ctx.fillStyle = COLORS.overEdge;
  for (const p of clipped.overEdgePoints) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, 4 * unit, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(p.x - 7 * unit, p.y);
    ctx.lineTo(p.x + 7 * unit, p.y);
    ctx.moveTo(p.x, p.y - 7 * unit);
    ctx.lineTo(p.x, p.y + 7 * unit);
    ctx.strokeStyle = COLORS.overEdge;
    ctx.lineWidth = 1.5 * unit;
    ctx.stroke();
  }
  ctx.restore();
  return { overEdgePoints: clipped.overEdgePoints };
}

function strokePath(ctx: CanvasRenderingContext2D, pts: Vec2[]): void {
  if (pts.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.stroke();
}

export function drawFeatureMarker(
  ctx: CanvasRenderingContext2D,
  p: Vec2,
  color: string,
  radius = 5,
): void {
  const unit = 1 / (ctx.getTransform().a || 1);
  ctx.save();
  ctx.fillStyle = '#fff';
  ctx.strokeStyle = color;
  ctx.lineWidth = 2 * unit;
  ctx.beginPath();
  ctx.arc(p.x, p.y, radius * unit, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

export function featureWorldPos(feature: Feature, shape: BaseShape): Vec2 {
  return { x: shape.center.x + feature.offset.x, y: shape.center.y + feature.offset.y };
}
