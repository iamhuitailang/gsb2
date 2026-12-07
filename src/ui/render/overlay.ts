// 叠图渲染：统一在 B 的局部坐标系里。
// 底稿 B 原样画；底稿 A 的所有内容（形状/印刷线/对应点）经配准相似变换后叠加，
// 残差向量从“A 投影点”指向“B 目标点”，禁用点与离群点使用不同样式。

import type { AppState } from '../state.ts';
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
import { applySim, type Similarity, type Vec2 } from '../../geometry/transform.ts';
import { activeOverlaySim, computeFit, corrLocalPos, guideAnchorWorld } from '../selectors.ts';
import { poseToSim, invertSim } from '../../geometry/transform.ts';

export function renderOverlay(
  ctx: CanvasRenderingContext2D,
  s: AppState,
  vp: Viewport,
  logicalW: number,
  logicalH: number,
): { sim: Similarity | null } {
  const fit = computeFit(s);
  const sim = activeOverlaySim(fit, s.overlayUseConsensus);
  const w = logicalW;
  const h = logicalH;
  const sheetB = s.sheetB;

  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#e2e8f0';
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  ctx.translate(vp.offsetX, vp.offsetY);
  ctx.scale(vp.scale, vp.scale);

  drawGrid(ctx, sheetB.gridSize, sheetB.width, sheetB.height);
  drawPaper(ctx, sheetB.width, sheetB.height, sheetB.crop);

  // ---- B 的印刷线（基准，原色实线 + 红超边）----
  for (const line of sheetB.baseLines) drawClippedPolyline(ctx, line.points, sheetB.crop);
  for (const shape of sheetB.shapes) drawShape(ctx, shape);

  // ---- A 经配准变换后的内容（半透明橙色）----
  if (sim) {
    ctx.save();
    ctx.globalAlpha = 0.55;
    const transformPath = (pts: Vec2[]): Vec2[] => pts.map((p) => applySim(sim, p));
    for (const line of s.sheetA.baseLines) {
      // A 的线先变换到 B 坐标，再受 B 的裁剪框约束
      drawClippedPolyline(ctx, transformPath(line.points), sheetB.crop);
    }
    ctx.globalAlpha = 0.85;
    for (const shape of s.sheetA.shapes) {
      const moved = {
        ...shape,
        center: applySim(sim, shape.center),
        radius: shape.radius * Math.hypot(sim.a, sim.b),
      };
      drawShape(ctx, moved);
    }
    drawTransformedWorldStrokes(ctx, s, sim);
    ctx.restore();
  }

  // ---- 对应点与残差 ----
  drawCorrespondencesAndResiduals(ctx, s, sim);

  // 定位脉冲
  if (s.locatePulse) {
    const pulse = Math.max(0, 1 - (Date.now() - s.locatePulse.at) / 1200);
    if (pulse > 0) drawLocateRing(ctx, s, sim, s.locatePulse.corrId, pulse);
  }

  ctx.restore();
  drawOverlayLegend(ctx, s, fit.status);
  return { sim };
}

function drawCorrespondencesAndResiduals(
  ctx: CanvasRenderingContext2D,
  s: AppState,
  sim: Similarity | null,
): void {
  const unit = 1 / (ctx.getTransform().a || 1);
  for (const c of s.correspondences) {
    if (!c.featureA || !c.featureB) continue;
    const posB = corrLocalPos(s.sheetB, c);
    const posA = corrLocalPos(s.sheetA, c);
    if (!posB || !posA) continue;
    const projected = sim ? applySim(sim, posA) : null;
    const isOutlier = computeFit(s).outlierIds.includes(c.id);
    const isSelected = c.id === s.selectedCorrId;

    if (projected) {
      // A 投影点：绿色实心
      ctx.save();
      ctx.fillStyle = c.enabled ? COLORS.projected : '#94a3b8';
      ctx.beginPath();
      ctx.arc(projected.x, projected.y, (isSelected ? 6 : 4.5) * unit, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // 残差向量：红箭头（禁用点画灰箭头但仍显示偏差长度）
      const rv: Vec2 = { x: posB.x - projected.x, y: posB.y - projected.y };
      const len = Math.hypot(rv.x, rv.y);
      if (len > 1e-6) {
        ctx.save();
        ctx.strokeStyle = !c.enabled ? '#94a3b8' : isOutlier ? COLORS.residual : '#ea580c';
        ctx.lineWidth = (isOutlier ? 2.4 : 1.6) * unit;
        drawArrow(ctx, projected, posB, unit);
        ctx.restore();
      }
    }

    // B 目标点：紫色空心
    drawFeatureMarker(ctx, posB, c.enabled ? COLORS.corrB : '#94a3b8', isSelected ? 7 : 5);

    if (isOutlier && c.enabled) {
      ctx.save();
      ctx.fillStyle = COLORS.residual;
      ctx.font = `${12 * unit}px sans-serif`;
      ctx.fillText('!', posB.x + 8 * unit, posB.y - 8 * unit);
      ctx.restore();
    }
  }
}

function drawArrow(ctx: CanvasRenderingContext2D, from: Vec2, to: Vec2, unit: number): void {
  const head = 7 * unit;
  const ang = Math.atan2(to.y - from.y, to.x - from.x);
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(to.x - head * Math.cos(ang - Math.PI / 6), to.y - head * Math.sin(ang - Math.PI / 6));
  ctx.lineTo(to.x - head * Math.cos(ang + Math.PI / 6), to.y - head * Math.sin(ang + Math.PI / 6));
  ctx.closePath();
  ctx.fillStyle = ctx.strokeStyle as string;
  ctx.fill();
}

function drawLocateRing(
  ctx: CanvasRenderingContext2D,
  s: AppState,
  sim: Similarity | null,
  corrId: string,
  pulse: number,
): void {
  const c = s.correspondences.find((x) => x.id === corrId);
  if (!c) return;
  const posB = c.featureB ? corrLocalPos(s.sheetB, c) : null;
  const posA = c.featureA ? corrLocalPos(s.sheetA, c) : null;
  const unit = 1 / (ctx.getTransform().a || 1);
  const points = [posB, posA && sim ? applySim(sim, posA) : null].filter(Boolean) as Vec2[];
  ctx.save();
  ctx.strokeStyle = '#f59e0b';
  ctx.globalAlpha = pulse;
  ctx.lineWidth = 2.5 * unit;
  for (const p of points) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, (12 + (1 - pulse) * 26) * unit, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

/** 原纸世界里的自由线/引导线，经 A 位姿逆变换再经配准变换带到 B 坐标 */
function drawTransformedWorldStrokes(ctx: CanvasRenderingContext2D, s: AppState, sim: Similarity): void {
  const invPoseA = invertSim(poseToSim(s.poseA));
  const unit = 1 / (ctx.getTransform().a || 1);
  ctx.save();
  ctx.beginPath();
  ctx.rect(s.sheetB.crop.x, s.sheetB.crop.y, s.sheetB.crop.w, s.sheetB.crop.h);
  ctx.clip();

  for (const stroke of s.freeStrokes) {
    const pts = stroke.points.map((p) => applySim(sim, applySim(invPoseA, p)));
    ctx.strokeStyle = stroke.color;
    // 世界线宽 -> A 局部（除 A 位姿缩放）-> B 局部（乘配准缩放）
    ctx.lineWidth = ((stroke.width / Math.max(s.poseA.scale, 1e-6)) * Math.hypot(sim.a, sim.b)) * unit;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.stroke();
  }
  for (const g of s.guideLines) {
    const anchor = guideAnchorWorld(s, g);
    const a = applySim(sim, applySim(invPoseA, anchor.pos));
    const b = applySim(sim, applySim(invPoseA, g.freeEnd));
    ctx.strokeStyle = anchor.dangling ? COLORS.dangling : COLORS.guide;
    ctx.lineWidth = 1.6 * unit;
    ctx.setLineDash([7 * unit, 4 * unit]);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.restore();
}

function drawOverlayLegend(ctx: CanvasRenderingContext2D, s: AppState, status: string): void {
  const lines = [
    `叠图坐标系：底稿 B 局部坐标（格 ${s.sheetB.gridSize}）`,
    `● 绿=A 配准投影点  ○ 紫=B 目标点  → 红/橙箭头=残差向量`,
    `模式：${s.overlayUseConsensus ? 'RANSAC 共识集参考变换' : '全点最小二乘变换'}｜状态：${status}`,
  ];
  ctx.save();
  ctx.font = '12px sans-serif';
  const boxW = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 24;
  const boxH = 62;
  const x = 8;
  const y = s.canvasSizes.h - boxH - 8;
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  ctx.fillRect(x, y, boxW, boxH);
  ctx.strokeStyle = '#cbd5e1';
  ctx.strokeRect(x, y, boxW, boxH);
  ctx.fillStyle = '#334155';
  lines.forEach((l, i) => ctx.fillText(l, x + 10, y + 20 + i * 18));
  ctx.restore();
}
