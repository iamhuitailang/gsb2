// 单张底稿画布渲染：纸张/网格/小图形/裁剪与超边/特征与对应点/原纸线条投影。

import type { AppState } from '../state.ts';
import type { Sheet } from '../../geometry/types.ts';
import type { Viewport } from '../viewport.ts';
import { toScreen } from '../viewport.ts';
import {
  drawClippedPolyline,
  drawFeatureMarker,
  drawGrid,
  drawPaper,
  drawShape,
  COLORS,
} from '../drawing/shapes.ts';
import { poseToSim } from '../../geometry/transform.ts';
import { invertSim, applySim } from '../../geometry/transform.ts';
import { corrLocalPos, guideAnchorWorld } from '../selectors.ts';

export interface SheetRenderOpts {
  highlightCorrId?: string | null;
  pulseAt?: number | null;
  /** 是否把原纸世界里的自由线/引导线投影到本图 */
  showWorldStrokes: boolean;
}

export function renderSheet(
  ctx: CanvasRenderingContext2D,
  s: AppState,
  side: 'A' | 'B',
  vp: Viewport,
  opts: SheetRenderOpts,
  logicalW: number,
  logicalH: number,
): void {
  const sheet = side === 'A' ? s.sheetA : s.sheetB;
  const w = logicalW;
  const h = logicalH;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#e2e8f0';
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  ctx.translate(vp.offsetX, vp.offsetY);
  ctx.scale(vp.scale, vp.scale);

  drawGrid(ctx, sheet.gridSize, sheet.width, sheet.height);
  drawPaper(ctx, sheet.width, sheet.height, sheet.crop);

  // 印刷参考线（裁剪 + 超边）
  for (const line of sheet.baseLines) {
    drawClippedPolyline(ctx, line.points, sheet.crop);
  }

  // 小图形
  for (const shape of sheet.shapes) drawShape(ctx, shape);

  if (opts.showWorldStrokes) drawWorldStrokesInLocal(ctx, s, side);

  drawFeatureAndCorrMarkers(ctx, s, side, opts);

  ctx.restore();
  drawAxisHint(ctx, sheet, vp, s.canvasSizes.h);
}

function drawFeatureAndCorrMarkers(
  ctx: CanvasRenderingContext2D,
  s: AppState,
  side: 'A' | 'B',
  opts: SheetRenderOpts,
): void {
  const sheet = side === 'A' ? s.sheetA : s.sheetB;
  const unit = 1 / (ctx.getTransform().a || 1);

  // 未参与对应的特征：空心小圈
  const usedFeatureIds = new Set(
    s.correspondences.map((c) => (side === 'A' ? c.featureA : c.featureB)).filter(Boolean) as string[],
  );
  for (const f of sheet.features) {
    if (usedFeatureIds.has(f.id)) continue;
    const shape = sheet.shapes.find((sh) => sh.id === f.shapeId)!;
    const p = { x: shape.center.x + f.offset.x, y: shape.center.y + f.offset.y };
    drawFeatureMarker(ctx, p, COLORS.featureAlt, 3.5);
  }

  // 对应点
  for (const c of s.correspondences) {
    const featureId = side === 'A' ? c.featureA : c.featureB;
    if (!featureId) continue;
    const p = corrLocalPos(sheet, c);
    if (!p) continue;
    const isSel = c.id === (opts.highlightCorrId ?? s.selectedCorrId);
    const color = c.enabled ? (side === 'A' ? COLORS.corrA : COLORS.corrB) : '#94a3b8';
    drawFeatureMarker(ctx, p, color, isSel ? 7 : 5);
    if (!c.enabled) {
      ctx.save();
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1.6 * unit;
      ctx.beginPath();
      ctx.moveTo(p.x - 6 * unit, p.y - 6 * unit);
      ctx.lineTo(p.x + 6 * unit, p.y + 6 * unit);
      ctx.stroke();
      ctx.restore();
    }
    if (isSel) {
      const pulse = opts.pulseAt ? Math.max(0, 1 - (Date.now() - opts.pulseAt) / 1200) : 0;
      if (pulse > 0) {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.globalAlpha = pulse;
        ctx.lineWidth = 2 * unit;
        ctx.beginPath();
        ctx.arc(p.x, p.y, (10 + (1 - pulse) * 18) * unit, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  // 绘制引导线时的悬停锚点
  if (s.tool === 'guide' && s.drawingGuide && s.drawingGuide.sheet === side) {
    drawFeatureMarker(ctx, s.drawingGuide.local, COLORS.guide, 6);
  }
}

/** 把世界坐标里的自由线/引导线按当前底稿位姿反投影到本局部坐标 */
function drawWorldStrokesInLocal(ctx: CanvasRenderingContext2D, s: AppState, side: 'A' | 'B'): void {
  const pose = side === 'A' ? s.poseA : s.poseB;
  const inv = invertSim(poseToSim(pose));
  const unit = 1 / (ctx.getTransform().a || 1);

  ctx.save();
  // 先按裁剪框裁剪，保证投影到新图的线也只显示纸面可见部分
  const sheet = side === 'A' ? s.sheetA : s.sheetB;
  ctx.beginPath();
  ctx.rect(sheet.crop.x, sheet.crop.y, sheet.crop.w, sheet.crop.h);
  ctx.clip();

  for (const stroke of s.freeStrokes) {
    const pts = stroke.points.map((p) => applySim(inv, p));
    ctx.strokeStyle = stroke.color;
    // 世界线宽换算到局部坐标（位姿含缩放时保证视觉粗细一致）
    ctx.lineWidth = (stroke.width / Math.max(pose.scale, 1e-6)) * unit;
    ctx.globalAlpha = 0.9;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  for (const g of s.guideLines) {
    const anchor = guideAnchorWorld(s, g);
    const a = applySim(inv, anchor.pos);
    const b = applySim(inv, g.freeEnd);
    ctx.strokeStyle = anchor.dangling ? COLORS.dangling : COLORS.guide;
    ctx.lineWidth = 1.6 * unit;
    ctx.setLineDash([7 * unit, 4 * unit]);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.setLineDash([]);
    drawFeatureMarker(ctx, a, anchor.dangling ? COLORS.dangling : COLORS.guide, 4);
  }
  ctx.restore();
}

function drawAxisHint(ctx: CanvasRenderingContext2D, sheet: Sheet, vp: Viewport, h: number): void {
  const origin = toScreen(vp, { x: 0, y: 0 });
  const xEnd = toScreen(vp, { x: 48, y: 0 });
  const yEnd = toScreen(vp, { x: 0, y: 48 });
  ctx.save();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#dc2626';
  ctx.beginPath();
  ctx.moveTo(origin.x, origin.y);
  ctx.lineTo(xEnd.x, xEnd.y);
  ctx.stroke();
  ctx.strokeStyle = '#16a34a';
  ctx.beginPath();
  ctx.moveTo(origin.x, origin.y);
  ctx.lineTo(yEnd.x, yEnd.y);
  ctx.stroke();
  ctx.fillStyle = '#334155';
  ctx.font = '11px sans-serif';
  ctx.fillText(`${sheet.id} 局部坐标 · 格 ${sheet.gridSize}`, 10, h - 10);
  ctx.fillStyle = '#dc2626';
  ctx.fillText('x', xEnd.x + 3, xEnd.y + 3);
  ctx.fillStyle = '#16a34a';
  ctx.fillText('y', yEnd.x + 3, yEnd.y + 3);
  ctx.restore();
}
