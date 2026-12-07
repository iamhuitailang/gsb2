// 从 AppState 派生拟合输入与各类坐标，渲染层与侧栏共用，保证口径一致。

import type { AppState } from './state.ts';
import type { Correspondence, Sheet } from '../geometry/types.ts';
import { featureLocalPosition } from '../geometry/types.ts';
import {
  applySim,
  fitSimilarity,
  poseToSim,
  type FitPointPair,
  type FitResult,
  type Similarity,
  type Vec2,
} from '../geometry/transform.ts';

/** 对应点在指定底稿局部坐标中的实际位置（含微调） */
export function corrLocalPos(sheet: Sheet, corr: Correspondence): Vec2 | null {
  const featureId = sheet.id === 'A' ? corr.featureA : corr.featureB;
  const base = featureLocalPosition(sheet, featureId);
  if (!base) return null;
  const nudge = sheet.id === 'A' ? corr.nudgeA : corr.nudgeB;
  return { x: base.x + nudge.x, y: base.y + nudge.y };
}

export function buildFitPairs(s: AppState): FitPointPair[] {
  return s.correspondences
    .filter((c) => c.featureA && c.featureB)
    .map((c) => {
      const src = corrLocalPos(s.sheetA, c)!;
      const tgt = corrLocalPos(s.sheetB, c)!;
      return { id: c.id, source: src, target: tgt, enabled: c.enabled };
    });
}

export function computeFit(s: AppState): FitResult {
  return fitSimilarity(buildFitPairs(s));
}

/** 叠图实际使用的变换：全点 LS 或 RANSAC 共识集参考 */
export function activeOverlaySim(fit: FitResult, useConsensus: boolean): Similarity | null {
  if (useConsensus && fit.consensusSim) return fit.consensusSim;
  return fit.sim;
}

/** 底稿局部坐标 -> 原纸世界坐标 */
export function sheetLocalToWorld(s: AppState, side: 'A' | 'B', p: Vec2): Vec2 {
  const pose = side === 'A' ? s.poseA : s.poseB;
  return applySim(poseToSim(pose), p);
}

/** 原纸世界坐标 -> 底稿局部坐标 */
export function worldToSheetLocal(s: AppState, side: 'A' | 'B', p: Vec2): Vec2 {
  const pose = side === 'A' ? s.poseA : s.poseB;
  const inv = invertPose(pose);
  return applySim(inv, p);
}

function invertPose(pose: { tx: number; ty: number; angleDeg: number; scale: number }): Similarity {
  const sim = poseToSim(pose);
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

/** 引导线锚点的世界坐标；换图导致特征失效（featureId 为 null）时按局部快照绘制并标记悬空 */
export function guideAnchorWorld(s: AppState, guide: {
  anchorSheet: 'A' | 'B';
  anchorFeatureId: string | null;
  anchorLocal: Vec2;
}): { pos: Vec2; dangling: boolean } {
  const sheet = guide.anchorSheet === 'A' ? s.sheetA : s.sheetB;
  const local = guide.anchorLocal;
  // featureId 被置空即表示原特征已随换图移除：保留快照位置，但标记悬空
  const dangling = guide.anchorFeatureId === null;
  return { pos: sheetLocalToWorld(s, guide.anchorSheet, local), dangling };
}

/** 每个启用对应点当前支持的自由度说明（DOF 徽章数据） */
export function dofSummary(fit: FitResult): { label: string; tone: 'ok' | 'warn' | 'bad' }[] {
  const badges: { label: string; tone: 'ok' | 'warn' | 'bad' }[] = [];
  if (fit.n === 0) {
    badges.push({ label: '无约束', tone: 'bad' });
    return badges;
  }
  badges.push({ label: '平移 ✓', tone: 'ok' });
  if (fit.n === 1) {
    badges.push({ label: '旋转？不可观测', tone: 'bad' });
    badges.push({ label: '缩放？不可观测', tone: 'bad' });
    return badges;
  }
  if (fit.status === 'ill-conditioned') {
    badges.push({ label: '旋转？病态', tone: 'warn' });
    badges.push({ label: '缩放？病态', tone: 'warn' });
    return badges;
  }
  badges.push({ label: '旋转 ✓', tone: 'ok' });
  badges.push({ label: '等比缩放 ✓', tone: 'ok' });
  if (fit.n === 2) badges.push({ label: '无冗余·不能自检', tone: 'warn' });
  if (fit.n >= 3) badges.push({ label: `冗余 ${fit.n - 2} 组·可自检`, tone: 'ok' });
  return badges;
}
