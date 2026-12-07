// 集中式应用状态 + 订阅机制。所有模块只改 state，再由主循环统一重绘，
// 避免 Canvas/DOM 各自持有一份会漂移的副本。

import type { Correspondence, FreeStroke, GuideLine, Sheet } from '../geometry/types.ts';
import type { Pose } from '../geometry/transform.ts';
import { IDENTITY_POSE } from '../geometry/transform.ts';
import type { Viewport } from './viewport.ts';
import { createViewport } from './viewport.ts';
import { demoFreeStrokes, demoGuideLines, generateSheetA, generateSheetB, defaultCorrespondences } from '../geometry/sample.ts';

export type Tool = 'pan' | 'pair' | 'free' | 'guide';

export interface AppState {
  sheetA: Sheet;
  sheetB: Sheet;
  poseA: Pose;
  poseB: Pose;
  correspondences: Correspondence[];
  freeStrokes: FreeStroke[];
  guideLines: GuideLine[];
  tool: Tool;
  /** pair 工具下正在等待另一侧特征的对应行 id */
  pendingCorrId: string | null;
  /** pair 工具下准备新建对应时先点选的一侧 */
  pendingSide: 'A' | 'B' | null;
  selectedCorrId: string | null;
  /** 叠图定位脉冲（行点击触发，按时间戳过期） */
  locatePulse: { corrId: string; at: number } | null;
  vpA: Viewport;
  vpB: Viewport;
  vpOverlay: Viewport;
  vpWorld: Viewport;
  showWorldView: boolean;
  /** 叠图显示全点 LS 还是 RANSAC 共识集参考 */
  overlayUseConsensus: boolean;
  /** 绘制中的自由线（世界坐标） */
  drawingStroke: Vec2[] | null;
  /** 绘制中的引导线锚点信息 */
  drawingGuide: { sheet: 'A' | 'B'; featureId: string | null; local: import('../geometry/transform.ts').Vec2 } | null;
  canvasSizes: { w: number; h: number };
}

import type { Vec2 } from '../geometry/transform.ts';

type Listener = () => void;

let state: AppState;
const listeners = new Set<Listener>();

export function getState(): AppState {
  return state;
}

export function subscribe(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function notify(): void {
  for (const fn of listeners) fn();
}

export function update(mutator: (s: AppState) => void): void {
  mutator(state);
  notify();
}

let corrSeq = 100;

export function nextCorrId(): string {
  corrSeq += 1;
  return `corr-manual-${corrSeq}`;
}

let strokeSeq = 100;
export function nextStrokeId(): string {
  strokeSeq += 1;
  return `stroke-${strokeSeq}`;
}

let guideSeq = 100;
export function nextGuideId(): string {
  guideSeq += 1;
  return `guide-${guideSeq}`;
}

export function initState(canvasW: number, canvasH: number): AppState {
  const sheetA = generateSheetA();
  const sheetB = generateSheetB(sheetA);
  const size = { w: canvasW, h: canvasH };
  state = {
    sheetA,
    sheetB,
    poseA: { ...IDENTITY_POSE },
    poseB: { ...IDENTITY_POSE },
    correspondences: defaultCorrespondences(sheetA, sheetB).map((c) => ({
      ...c,
      nudgeA: { x: 0, y: 0 },
      nudgeB: { x: 0, y: 0 },
      enabled: true,
    })),
    freeStrokes: demoFreeStrokes(),
    guideLines: demoGuideLines(sheetA),
    tool: 'pan',
    pendingCorrId: null,
    pendingSide: null,
    selectedCorrId: null,
    locatePulse: null,
    vpA: createViewport(canvasW, canvasH, sheetA.width, sheetA.height),
    vpB: createViewport(canvasW, canvasH, sheetB.width, sheetB.height),
    vpOverlay: createViewport(canvasW, canvasH, sheetB.width, sheetB.height),
    vpWorld: createViewport(canvasW, canvasH, 1000, 800),
    showWorldView: false,
    overlayUseConsensus: false,
    drawingStroke: null,
    drawingGuide: null,
    canvasSizes: size,
  };
  return state;
}

/** 换底稿：保留世界坐标里的全部旧线，只替换指定一侧的形状/印刷线 */
export function replaceSheet(side: 'A' | 'B', seed: number): void {
  update((s) => {
    if (side === 'A') {
      const next = generateSheetA(seed);
      next.generationToken = s.sheetA.generationToken + 1;
      s.sheetA = next;
      // 旧 A 是另一批形状：对应引用与引导锚点全部失效（局部快照保留，可回原坐标查看）
      for (const g of s.guideLines) {
        if (g.anchorSheet === 'A') g.anchorFeatureId = null;
      }
      for (const c of s.correspondences) c.featureA = null;
    } else {
      const next = generateSheetB(s.sheetA, seed);
      next.generationToken = s.sheetB.generationToken + 1;
      s.sheetB = next;
      for (const g of s.guideLines) {
        if (g.anchorSheet === 'B') g.anchorFeatureId = null;
      }
      for (const c of s.correspondences) c.featureB = null;
    }
  });
}

/** 重置示例：恢复 90°+半缩底稿、默认对应与演示线条 */
export function resetDemo(): void {
  const { w, h } = state.canvasSizes;
  const fresh = initState(w, h);
  state = fresh;
  notify();
}

export function setCanvasSize(w: number, h: number): void {
  state.canvasSizes = { w, h };
}
