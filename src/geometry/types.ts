// 底稿数据模型：小图形生成的形状、可对位特征、裁剪框、原纸上的线。

import type { Vec2 } from './transform.ts';
import type { Rect } from './clip.ts';

export type ShapeKind = 'circle' | 'rect' | 'triangle' | 'cross' | 'diamond';

export interface BaseShape {
  id: string;
  kind: ShapeKind;
  /** 图形锚点（局部坐标）；特征点可附着于此 */
  center: Vec2;
  /** 图形外接半径（局部单位） */
  radius: number;
  label: string;
}

/** 可被选为对位点的特征 */
export interface Feature {
  id: string;
  shapeId: string;
  /** 特征相对图形中心的偏移（局部坐标），例如圆心为 (0,0)、角点为半径方向 */
  offset: Vec2;
  label: string;
}

/** 原纸上自由绘制的线，存世界坐标 */
export interface FreeStroke {
  id: string;
  points: Vec2[];
  color: string;
  width: number;
}

/** 连接到特征的引导线：锚点随底稿位姿/换图联动，尾部自由点保持世界坐标 */
export interface GuideLine {
  id: string;
  anchorSheet: 'A' | 'B';
  anchorFeatureId: string | null;
  /** 锚点在该底稿局部坐标中的快照（特征被换图删掉时仍可显示悬空标记） */
  anchorLocal: Vec2;
  /** 自由端点（世界坐标） */
  freeEnd: Vec2;
  color: string;
}

/** 底稿上印刷的参考折线（可能被裁掉一半），存各自局部坐标 */
export interface BasePolyline {
  id: string;
  points: Vec2[];
}

export interface Sheet {
  id: 'A' | 'B';
  name: string;
  width: number;
  height: number;
  /** 一格的边长（局部单位），所有微调/偏移按格对齐 */
  gridSize: number;
  shapes: BaseShape[];
  features: Feature[];
  baseLines: BasePolyline[];
  /** 实际可见的裁剪纸边（局部坐标） */
  crop: Rect;
  /** 每次换底稿自增：即使 id 规则相同，也标识这是一批新形状，旧引用应失效 */
  generationToken: number;
  /** 生成时的已知真值变换（仅示例用，用于核对拟合结果） */
  groundTruth?: import('./transform.ts').Similarity;
}

/** 一对对应特征（允许任一侧先空着，等待点选） */
export interface Correspondence {
  id: string;
  featureA: string | null;
  featureB: string | null;
  /** 手动微调偏移（局部坐标，格距的整数倍），用于“偏开 5 格” */
  nudgeA: Vec2;
  nudgeB: Vec2;
  enabled: boolean;
}

export interface WorldState {
  freeStrokes: FreeStroke[];
  guideLines: GuideLine[];
}

export function featureLocalPosition(sheet: Sheet, featureId: string | null): Vec2 | null {
  if (!featureId) return null;
  const f = sheet.features.find((x) => x.id === featureId);
  if (!f) return null;
  const shape = sheet.shapes.find((s) => s.id === f.shapeId);
  if (!shape) return null;
  return { x: shape.center.x + f.offset.x, y: shape.center.y + f.offset.y };
}
