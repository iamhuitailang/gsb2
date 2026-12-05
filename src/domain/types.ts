import type { Rotation } from './geometry';

/** 标记载体：paper = 印在纸上（随图旋转/翻面）；ground = 跟着地面读（字形始终屏幕正向） */
export type MarkerSurface = 'paper' | 'ground';

/** 标记当前显示样式（仅外观，定位仍由 source 源格决定） */
export type DisplayStyle = 'badge' | 'glyph';

/** 一个标记在某张图某格上的落点（片段）。同一条物理标记可被拆到多张图/多格 */
export interface MarkerFragment {
  /** 所属局部图 id */
  tileId: string;
  /** 源格列（局部坐标，永不随显示变换改变） */
  col: number;
  /** 源格行 */
  row: number;
  /** 该片段占整枚标记的比例：1 完整、0.5 半枚（被邻片遮挡或跨边截断） */
  coverage: number;
}

export interface Marker {
  id: string;
  /** 短代码，印在很密的网格上 */
  code: string;
  surface: MarkerSurface;
  /** 显示样式，可在页面切换；不影响 source 定位 */
  style: DisplayStyle;
  /** 标记小字色，模拟「有色差」：核对时用来对照不同图上的读数是否一致 */
  ink: string;
  fragments: MarkerFragment[];
  /** 备注，例如被邻片遮挡的细节 */
  note?: string;
}

/** 跨拼接边标记的人工核对结论 */
export type SeamDecision = 'unreviewed' | 'same' | 'split' | 'half-missing';

export interface SeamGroup {
  id: string;
  /** 候选同物标记的 marker id 列表（同名、落在拼接边两侧） */
  markerIds: string[];
  decision: SeamDecision;
  /** 人工填写的核对依据原文，重渲染不丢失 */
  manualNote: string;
  /** 系统生成的完整依据（含源格坐标、变换快照、点击来源），随导出输出 */
  evidence: string;
  reviewedAt?: string;
}

export interface CellData {
  col: number;
  row: number;
  /** 格内短代码（密集网格印刷码） */
  code: string;
}

export interface Tile {
  id: string;
  /** 编号，页面与导出均以编号称呼 */
  label: string;
  cols: number;
  rows: number;
  cells: CellData[][];
  transform: {
    position: { x: number; y: number };
    rotation: Rotation;
    flip: boolean;
    cellSize: number;
  };
  /** 图层层级，数字越大越靠上；只决定遮挡/拾取顺序，绝不参与朝向计算 */
  zOrder: number;
  /** 锁住后始终参与下层拾取，不被上层挡住 */
  pickLocked: boolean;
}

export interface AppState {
  tiles: Tile[];
  markers: Marker[];
  seamGroups: SeamGroup[];
  /** 全局/单标记显示样式切换记录用 */
  styleOverride: DisplayStyle | 'native';
}

/** 格图被点中后的一条来源记录；重合区域一次点击可能产生多条 */
export interface CellHit {
  tileId: string;
  col: number;
  row: number;
  local: { x: number; y: number };
  /** 命中时该图的变换快照，写入核对依据 */
  transformSnapshot: {
    rotation: Rotation;
    flip: boolean;
    position: { x: number; y: number };
    cellSize: number;
  };
  cellCode: string;
  zOrder: number;
}
