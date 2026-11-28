// 场景、事件、渲染结果共用的数据结构。
// 核心引擎不依赖 DOM, 浏览器与 Node 复用同一份代码, 保证逐像素结果可比。

/** 轴对齐整数矩形, 单位为画布像素; 允许越界(图外部分在裁剪时处理)。 */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** RGBA 颜色, 分量均为 0..255 整数。 */
export interface RGBAColor {
  r: number;
  g: number;
  b: number;
}

/**
 * 一张半透明卡片。
 * 形状为圆角矩形(半径 radius), fill 与 alpha 决定混合色, id 跨帧稳定。
 */
export interface Card {
  id: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  radius: number;
  fill: RGBAColor;
  /** 0..1, 卡片自身不透明度。 */
  alpha: number;
}

export type EventKind = "move" | "delete" | "reorder" | "alpha";

export interface MoveEvent {
  kind: "move";
  id: string;
  x: number;
  y: number;
}

export interface DeleteEvent {
  kind: "delete";
  id: string;
}

/** toIndex 相对事件应用后的数组位置(数组下标, 越小越靠下)。 */
export interface ReorderEvent {
  kind: "reorder";
  id: string;
  toIndex: number;
}

export interface AlphaEvent {
  kind: "alpha";
  id: string;
  alpha: number;
}

export type SceneEvent = MoveEvent | DeleteEvent | ReorderEvent | AlphaEvent;

/** 一帧 = 应用一组事件后的场景状态。同一帧内多个事件一起生效。 */
export interface Frame {
  /** 第 0 帧为初始帧, 事件列表为空。 */
  index: number;
  title: string;
  note: string;
  events: SceneEvent[];
  /** 应用事件后的卡片数组, 下标即前后顺序(z 序)。 */
  cards: Card[];
}

export interface Scenario {
  id: string;
  name: string;
  width: number;
  height: number;
  /** 不透明画布底色。 */
  background: RGBAColor;
  initialCards: Card[];
  frames: Frame[];
}

/** 跨环境通用的像素缓冲, data 为逐像素 RGBA, 行优先, 长度 = w*h*4。 */
export interface PixelBuffer {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/** 单个脏矩形及其裁剪统计。 */
export interface DirtyRectStat {
  rect: Rect;
  /** 裁剪到画布内的矩形; null 表示完全在图外。 */
  clipped: Rect | null;
  /** 原始(未裁剪)面积。 */
  rawArea: number;
  /** 裁剪后落在画布内的面积。 */
  clippedArea: number;
  /** 完全落在画布外的面积。 */
  offscreenArea: number;
}

/** 一帧的脏区域汇总数据。 */
export interface DirtyStats {
  rects: DirtyRectStat[];
  /** 各脏矩形裁剪后面积直接相加(重叠部分被重复计入)。 */
  sumRectArea: number;
  /** 裁剪后取并集的真实像素数(重叠像素只算一次)。 */
  unionArea: number;
  /** 两处及以上脏矩形互相重叠的像素数。 */
  overlapArea: number;
  /** 所有脏矩形原始面积中落在画布外的像素总数。 */
  totalOffscreenArea: number;
  /** 本帧局部模式实际重画的像素数(= unionArea)。 */
  repaintPixels: number;
}

/** 逐像素比对结果。 */
export interface DiffResult {
  equal: boolean;
  diffPixels: number;
  /** 第一个不一致像素的线性下标(像素下标, 非字节下标); 无分歧时为 -1。 */
  firstDiffIndex: number;
  firstDiffCoord: { x: number; y: number } | null;
  /** 所有差异像素的包围盒; 无差异时为 null。 */
  diffBounds: Rect | null;
  hashFull: string;
  hashPartial: string;
}

/** 单帧跑完两种模式后的完整记录。 */
export interface FrameResult {
  frameIndex: number;
  title: string;
  note: string;
  full: PixelBuffer;
  partial: PixelBuffer;
  diff: DiffResult;
  dirty: DirtyStats;
  /** 全量模式本帧重画像素数(恒等于画布面积)。 */
  fullRepaintPixels: number;
}

/** 局部重画的故障注入开关, 用来演示「旧影子」类错误。 */
export type FaultMode =
  | "none"
  /** 只重画新位置, 漏掉旧位置 -> 卡片移开后留下旧影子。 */
  | "ghost-old-rect"
  /** 重画时只画发生变化的卡片, 跳过底下未变动的半透明卡片。 */
  | "skip-below";

export interface RunOptions {
  fault?: FaultMode;
}
