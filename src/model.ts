/**
 * 数据模型：乐团教案校样页
 * 所有纵向尺寸统一用「格」表示（1 格 = mmPerUnit 毫米），横向用毫米。
 */

/** 格：版心高度的计量单位 */
export type Units = number;

export interface PageSetup {
  /** 纸宽（毫米），内置两种纸宽供打印前核对 */
  paperWidthMm: number;
  /** 页边距（毫米，左右相同），改它即改行宽 */
  marginMm: number;
  /** 排练纸栏数：单栏或双栏 */
  columns: 1 | 2;
  /** 栏间距（毫米） */
  columnGapMm: number;
  /** 字级（磅） */
  fontSizePt: number;
  /** 每栏可用高度（格） */
  columnHeightUnits: Units;
  /** 1 格合多少毫米 */
  mmPerUnit: number;
}

/** 已固定的版心位置：第几栏、距栏顶几格 */
export interface LockSpec {
  column: number;
  y: Units;
}

interface BlockBase {
  id: string;
  label: string;
  /** 锁定后不参与流动，位置固定；被挤压时显示冲突而不是挪走 */
  locked?: LockSpec;
  /** 连续阅读关系：本块接在哪一块后面（换栏时生成可点回的续接标记） */
  continuesFrom?: string;
}

/** 虚构短文段落 */
export interface ParaBlock extends BlockBase {
  kind: 'para';
  text: string;
}

/** 提示块（口头说明等） */
export interface HintBlock extends BlockBase {
  kind: 'hint';
  text: string;
}

/** 图例 */
export interface LegendBlock extends BlockBase {
  kind: 'legend';
  items: string[];
}

/** 图（占位，固定高度） */
export interface FigureBlock extends BlockBase {
  kind: 'figure';
  heightUnits: Units;
}

/** 题注：与图分隔后的实际距离不能超过 maxDistance 格 */
export interface CaptionBlock extends BlockBase {
  kind: 'caption';
  text: string;
  figureId: string;
  maxDistance: Units;
}

/** 已知高度的内容块（小样用，块高给定不依赖测量） */
export interface SolidBlock extends BlockBase {
  kind: 'solid';
  heightUnits: Units;
}

/**
 * 可伸缩留白。
 * min/ideal/max 单位都是格；group 同名的几个留白一起伸缩（同步等分、各自受 min/max 钳制）。
 * origin 区分用户手工留的（manual）和自动调整产生的（auto），重排后仍可分辨。
 */
export interface SpaceBlock extends BlockBase {
  kind: 'space';
  min: Units;
  ideal: Units;
  max: Units;
  group?: string;
  origin: 'manual' | 'auto';
  note?: string;
}

export type Block =
  | ParaBlock
  | HintBlock
  | LegendBlock
  | FigureBlock
  | CaptionBlock
  | SolidBlock
  | SpaceBlock;

export interface LessonDoc {
  title: string;
  blocks: Block[];
}
