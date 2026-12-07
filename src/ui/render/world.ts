// 原纸世界坐标视图：自由线与引导线始终画在它们被画下时的世界坐标里，
// 与当前选用哪张底稿无关。两张底稿的纸张轮廓按各自位姿投影进来，
// 因此替换底稿后仍能回到原坐标核对旧线；悬空引导锚点用洋红标出。

import type { AppState } from '../state.ts';
import type { Viewport } from '../viewport.ts';
import { drawGrid } from '../drawing/shapes.ts';
import { COLORS, drawFeatureMarker } from '../drawing/shapes.ts';
import { applySim, poseToSim, type Vec2 } from '../../geometry/transform.ts';
import { guideAnchorWorld } from '../selectors.ts';

const WORLD_W = 1100;
const WORLD_H = 900;
const WORLD_GRID = 40;

export function renderWorld(
  ctx: CanvasRenderingContext2D,
  s: AppState,
  vp: Viewport,
  logicalW: number,
  logicalH: number,
): void {
  const w = logicalW;
  const h = logicalH;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  ctx.translate(vp.offsetX, vp.offsetY);
  ctx.scale(vp.scale, vp.scale);
  const unit = 1 / (ctx.getTransform().a || 1);

  drawGrid(ctx, WORLD_GRID, WORLD_W, WORLD_H);
  ctx.save();
  ctx.strokeStyle = 'rgba(226,232,240,0.5)';
  ctx.lineWidth = 1.5 * unit;
  ctx.strokeRect(0, 0, WORLD_W, WORLD_H);
  ctx.restore();

  drawSheetFootprint(ctx, s, 'A', 'rgba(234,88,12,0.18)', COLORS.corrA, unit);
  drawSheetFootprint(ctx, s, 'B', 'rgba(124,58,237,0.18)', COLORS.corrB, unit);

  // 自由线：世界坐标原生绘制
  for (const stroke of s.freeStrokes) {
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = stroke.width * unit;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
    for (let i = 1; i < stroke.points.length; i++) ctx.lineTo(stroke.points[i].x, stroke.points[i].y);
    ctx.stroke();
  }

  // 引导线
  for (const g of s.guideLines) {
    const anchor = guideAnchorWorld(s, g);
    ctx.strokeStyle = anchor.dangling ? COLORS.dangling : COLORS.guide;
    ctx.lineWidth = 1.6 * unit;
    ctx.setLineDash([7 * unit, 4 * unit]);
    ctx.beginPath();
    ctx.moveTo(anchor.pos.x, anchor.pos.y);
    ctx.lineTo(g.freeEnd.x, g.freeEnd.y);
    ctx.stroke();
    ctx.setLineDash([]);
    drawFeatureMarker(ctx, anchor.pos, anchor.dangling ? COLORS.dangling : COLORS.guide, 5);
    if (anchor.dangling) {
      ctx.fillStyle = COLORS.dangling;
      ctx.font = `${11 * unit}px sans-serif`;
      ctx.fillText('悬空锚点（原特征已随换图移除）', anchor.pos.x + 8 * unit, anchor.pos.y - 8 * unit);
    }
  }

  ctx.restore();

  ctx.save();
  ctx.font = '12px sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.fillText('原纸世界坐标：自由线/引导线的永久存档视图，换底稿不改变这里的坐标', 12, h - 12);
  ctx.restore();
}

function drawSheetFootprint(
  ctx: CanvasRenderingContext2D,
  s: AppState,
  side: 'A' | 'B',
  fill: string,
  edge: string,
  unit: number,
): void {
  const sheet = side === 'A' ? s.sheetA : s.sheetB;
  const pose = side === 'A' ? s.poseA : s.poseB;
  const sim = poseToSim(pose);
  const corners: Vec2[] = [
    { x: 0, y: 0 },
    { x: sheet.width, y: 0 },
    { x: sheet.width, y: sheet.height },
    { x: 0, y: sheet.height },
  ].map((p) => applySim(sim, p));
  const cropCorners: Vec2[] = [
    { x: sheet.crop.x, y: sheet.crop.y },
    { x: sheet.crop.x + sheet.crop.w, y: sheet.crop.y },
    { x: sheet.crop.x + sheet.crop.w, y: sheet.crop.y + sheet.crop.h },
    { x: sheet.crop.x, y: sheet.crop.y + sheet.crop.h },
  ].map((p) => applySim(sim, p));

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(corners[0].x, corners[0].y);
  for (let i = 1; i < corners.length; i++) ctx.lineTo(corners[i].x, corners[i].y);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = edge;
  ctx.lineWidth = 2 * unit;
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(cropCorners[0].x, cropCorners[0].y);
  for (let i = 1; i < cropCorners.length; i++) ctx.lineTo(cropCorners[i].x, cropCorners[i].y);
  ctx.closePath();
  ctx.setLineDash([8 * unit, 5 * unit]);
  ctx.strokeStyle = 'rgba(255,255,255,0.7)';
  ctx.stroke();
  ctx.setLineDash([]);

  const labelPos = applySim(sim, { x: 12, y: 24 });
  ctx.fillStyle = edge;
  ctx.font = `${13 * unit}px sans-serif`;
  ctx.fillText(sheet.name, labelPos.x, labelPos.y);
  ctx.restore();
}
