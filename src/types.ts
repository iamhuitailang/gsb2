/**
 * 领域类型定义。
 * 全部坐标采用「格单位」:每个格子边长 CELL = 10,
 * 格 (r,c) 占据 [c*CELL, (c+1)*CELL] × [r*CELL, (r+1)*CELL]。
 */

/** 三种内置记号表面 */
export type MarkKind = 'bump' | 'groove' | 'blank';

export const MARK_KINDS: readonly MarkKind[] = ['bump', 'groove', 'blank'] as const;

export const MARK_LABEL: Record<MarkKind, string> = {
  bump: '凸点',
  groove: '沟槽',
  blank: '空格',
};

/** 一个 N×N 的记号图样;cells 按行优先存储 */
export interface Symbol {
  id: string;
  name: string;
  size: number;
  cells: MarkKind[];
  /** 内置图样不可改名/删除;用户图样可编辑 */
  builtin: boolean;
}

export interface Vec2 {
  x: number;
  y: number;
}

/** 触线的一段折线顶点(格单位坐标) */
export type DragPath = Vec2[];

/** 一次触线的可调参数 */
export interface ProbeConfig {
  /** 触针宽度(格单位),简化为矩形平底 */
  width: number;
  /** 触线速度,单位:格/秒。仅用于回放与时间标注,不改变几何结果 */
  speed: number;
  /** 观察视角(度),仅影响渲染,不参与几何计算 */
  viewAngleDeg: number;
  /** 采样站间距(格单位) */
  step: number;
  /** 判定「触感相同」时允许的高度差(格单位) */
  collisionTol: number;
}

/** 单格接触类别:跨过 / 擦边 / 未触及 */
export type TouchLevel = 'cross' | 'graze' | 'none';

export interface CellTouch {
  row: number;
  col: number;
  kind: MarkKind;
  level: Exclude<TouchLevel, 'none'>;
  /** 首次触及时刻(秒) */
  t0: number;
  /** 离开时刻(秒) */
  t1: number;
}

/** 一条触线的完整结果 */
export interface SweepResult {
  /** 按触及先后排序的格子序列 */
  touched: CellTouch[];
  /** 沿触线的平均高度剖面(已按触针宽度平均) */
  profile: HeightSample[];
  /** 触线总时长(秒) */
  duration: number;
  pathLength: number;
}

export interface HeightSample {
  /** 沿触线的弧长位置 */
  s: number;
  /** 触针底面平均高度(格单位) */
  h: number;
  /** 触针中心处高度 */
  hCenter: number;
}

/** 碰撞分析结果 */
export interface CollisionPair {
  aId: string;
  bId: string;
  /** a 旋转到与 b 触感相同的角度(度,0/90/180/270) */
  aRotationDeg: number;
  /** 该参数下二者是否在所有测试方向上都读不出差别 */
  collide: boolean;
  /** 使它们分开的触线方向(度);碰撞时为 null */
  separatingDirDeg: number | null;
  /** 最大剖面高度差(格单位) */
  maxDiff: number;
}

export interface AppState {
  version: 1;
  symbols: Symbol[];
  /** 当前在画板/编辑器里的图样 id */
  activeSymbolId: string;
  probe: ProbeConfig;
  /** 最近一次触线,重开页面后可原样回放 */
  lastPath: DragPath | null;
  /** 碰撞分析使用的触线方向集合(度) */
  testDirsDeg: number[];
}
