// 导出：配准前/后截图（离屏 Canvas 重绘，不依赖当前视口缩放）与对齐数据 JSON。

import type { AppState } from './state.ts';
import { computeFit, corrLocalPos, guideAnchorWorld } from './selectors.ts';
import {
  applySim,
  normalizeAngleDeg,
  poseToSim,
  simAngleDeg,
  simScale,
  type Similarity,
  type Vec2,
} from '../geometry/transform.ts';
import {
  drawClippedPolyline,
  drawFeatureMarker,
  drawGrid,
  drawPaper,
  drawShape,
  COLORS,
} from './drawing/shapes.ts';

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')!];
}

/** 配准前：A、B 各自按原始局部坐标并排，两者没有经过任何配准变换 */
export function renderBeforeImage(s: AppState): HTMLCanvasElement {
  const pad = 40;
  const scale = 1.4;
  const panelW = Math.max(s.sheetA.width, s.sheetB.width) * scale + pad * 2;
  const panelH = Math.max(s.sheetA.height, s.sheetB.height) * scale + pad * 2 + 30;
  const [canvas, ctx] = makeCanvas(panelW * 2 + pad, panelH);
  ctx.fillStyle = '#e2e8f0';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  drawSheetPanel(ctx, s.sheetA, pad, pad + 24, scale, '配准前 · 底稿 A（原始局部坐标）');
  drawSheetPanel(ctx, s.sheetB, panelW + pad, pad + 24, scale, '配准前 · 底稿 B（原始局部坐标）');
  return canvas;
}

function drawSheetPanel(
  ctx: CanvasRenderingContext2D,
  sheet: AppState['sheetA'],
  ox: number,
  oy: number,
  scale: number,
  title: string,
): void {
  ctx.save();
  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 15px sans-serif';
  ctx.fillText(title, ox, oy - 8);
  ctx.translate(ox, oy);
  ctx.scale(scale, scale);
  drawGrid(ctx, sheet.gridSize, sheet.width, sheet.height);
  drawPaper(ctx, sheet.width, sheet.height, sheet.crop);
  for (const line of sheet.baseLines) drawClippedPolyline(ctx, line.points, sheet.crop);
  for (const shape of sheet.shapes) drawShape(ctx, shape);
  ctx.restore();
}

/** 配准后：在 B 坐标系里叠加配准后的 A，并画残差向量与超边标记 */
export function renderAfterImage(s: AppState, sim: Similarity | null): HTMLCanvasElement {
  const fit = computeFit(s);
  const pad = 40;
  const scale = 1.6;
  const w = s.sheetB.width * scale + pad * 2;
  const h = s.sheetB.height * scale + pad * 2 + 60;
  const [canvas, ctx] = makeCanvas(w, h);
  ctx.fillStyle = '#e2e8f0';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 15px sans-serif';
  const mode = s.overlayUseConsensus ? 'RANSAC 共识集参考' : '全点最小二乘';
  ctx.fillText(`配准后叠图（${mode}）｜RMS=${fit.rms.toFixed(2)}，最大残差=${fit.maxAbsResidual.toFixed(2)}`, pad, 26);

  ctx.save();
  ctx.translate(pad, pad + 40);
  ctx.scale(scale, scale);
  const sheetB = s.sheetB;
  drawGrid(ctx, sheetB.gridSize, sheetB.width, sheetB.height);
  drawPaper(ctx, sheetB.width, sheetB.height, sheetB.crop);
  for (const line of sheetB.baseLines) drawClippedPolyline(ctx, line.points, sheetB.crop);
  for (const shape of sheetB.shapes) drawShape(ctx, shape);

  if (sim) {
    ctx.save();
    ctx.globalAlpha = 0.55;
    for (const line of s.sheetA.baseLines) {
      drawClippedPolyline(ctx, line.points.map((p) => applySim(sim, p)), sheetB.crop);
    }
    ctx.globalAlpha = 0.85;
    for (const shape of s.sheetA.shapes) {
      drawShape(ctx, {
        ...shape,
        center: applySim(sim, shape.center),
        radius: shape.radius * simScale(sim),
      });
    }
    ctx.restore();

    for (const c of s.correspondences) {
      if (!c.featureA || !c.featureB) continue;
      const posA = corrLocalPos(s.sheetA, c)!;
      const posB = corrLocalPos(s.sheetB, c)!;
      const projected = applySim(sim, posA);
      const isOutlier = fit.outlierIds.includes(c.id);
      ctx.save();
      ctx.fillStyle = c.enabled ? COLORS.projected : '#94a3b8';
      ctx.beginPath();
      ctx.arc(projected.x, projected.y, 4.5, 0, Math.PI * 2);
      ctx.fill();
      drawFeatureMarker(ctx, posB, c.enabled ? COLORS.corrB : '#94a3b8', 5);
      if (c.enabled && dist2(projected, posB) > 0.01) {
        ctx.strokeStyle = isOutlier ? COLORS.residual : '#ea580c';
        ctx.lineWidth = isOutlier ? 2.4 : 1.6;
        ctx.beginPath();
        ctx.moveTo(projected.x, projected.y);
        ctx.lineTo(posB.x, posB.y);
        ctx.stroke();
      }
      ctx.restore();
    }
  }
  ctx.restore();
  return canvas;
}

function dist2(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function downloadCanvas(canvas: HTMLCanvasElement, filename: string): void {
  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, 'image/png');
}

export function downloadJson(data: unknown, filename: string): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 对齐数据：变换参数、逐点残差、警告、裁剪与世界线条存档，全部可追溯 */
export function buildAlignmentJson(s: AppState): Record<string, unknown> {
  const fit = computeFit(s);
  const sim = s.overlayUseConsensus && fit.consensusSim ? fit.consensusSim : fit.sim;
  const points = s.correspondences.map((c) => {
    const posA = c.featureA ? corrLocalPos(s.sheetA, c) : null;
    const posB = c.featureB ? corrLocalPos(s.sheetB, c) : null;
    const projected = sim && posA ? applySim(sim, posA) : null;
    return {
      id: c.id,
      enabled: c.enabled,
      featureA: c.featureA,
      featureB: c.featureB,
      sourceLocal: posA,
      targetLocal: posB,
      projectedSource: projected,
      residualVector: projected && posB ? { x: posB.x - projected.x, y: posB.y - projected.y } : null,
      residual: fit.residuals.get(c.id) ?? null,
      isOutlier: fit.outlierIds.includes(c.id),
      inConsensus: fit.consensusIds.includes(c.id),
      nudgeA: c.nudgeA,
      nudgeB: c.nudgeB,
    };
  });
  return {
    exportedAt: new Date().toISOString(),
    sheets: {
      A: {
        name: s.sheetA.name,
        width: s.sheetA.width,
        height: s.sheetA.height,
        gridSize: s.sheetA.gridSize,
        crop: s.sheetA.crop,
        pose: s.poseA,
      },
      B: {
        name: s.sheetB.name,
        width: s.sheetB.width,
        height: s.sheetB.height,
        gridSize: s.sheetB.gridSize,
        crop: s.sheetB.crop,
        pose: s.poseB,
        groundTruth: s.sheetB.groundTruth ?? null,
      },
    },
    transform: sim
      ? {
          a: sim.a,
          b: sim.b,
          tx: sim.tx,
          ty: sim.ty,
          scale: simScale(sim),
          rotationDeg: normalizeAngleDeg(simAngleDeg(sim)),
          basis: 'A-local -> B-local（相似变换：平移+旋转+等比缩放）',
        }
      : null,
    fit: {
      status: fit.status,
      activePointCount: fit.n,
      rms: fit.rms,
      maxAbsResidual: fit.maxAbsResidual,
      conditionNumber: fit.conditionNumber,
      minPairSpread: fit.minPairSpread,
      ransacThreshold: fit.ransacThreshold,
      consensusRms: fit.consensusRms,
      warnings: fit.warnings,
    },
    points,
    worldStrokes: s.freeStrokes,
    guideLines: s.guideLines.map((g) => ({
      ...g,
      anchorWorld: guideAnchorWorld(s, g).pos,
      anchorDangling: guideAnchorWorld(s, g).dangling,
    })),
    worldToLocal: {
      poseAInverse: inversePose(s),
    },
  };
}

function inversePose(s: AppState): Similarity {
  const sim = poseToSim(s.poseA);
  const det = sim.a * sim.a + sim.b * sim.b;
  const ia = sim.a / det;
  const ib = -sim.b / det;
  return {
    a: ia,
    b: ib,
    tx: -(ia * sim.tx - ib * sim.ty),
    ty: -(ib * sim.tx + ia * sim.ty),
  };
}
