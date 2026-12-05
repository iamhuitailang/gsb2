/**
 * 核心领域模型。
 *
 * 术语：
 * - Item（图层项）：圆点 / 三角 / 短划等可单独出现、消失的图示元素。
 * - Page（页面）：一页讲义，保存基础图层项与若干 Step。
 * - Step（步骤）：学生点选过程中的一个停留点；根步骤是页面初始状态。
 * - Edge（步骤连线）：一次点选，携带这一次点选导致的若干 Effect（显示/隐藏图层项）。
 * - Effect 的 scope：
 *   - inherited：该图层项是“继承之前状态”的——一旦在某条路径上显示，
 *     后续共同步骤仍然可见，除非有显式 Effect 隐藏它。
 *   - branch：该图层项只属于当前分支，离开分支（回到共同步骤 / 进入别的分支）
 *     时由引擎自动回收，不允许留下多余图层。
 */

export type ShapeKind = 'dot' | 'triangle' | 'dash';

/** 讲义出处，支持逐项溯源 */
export interface SourceRef {
  /** 讲义名称，例如《几何上册》 */
  book: string;
  /** 页码 */
  page: number;
  /** 图号 / 题号，可选 */
  figure?: string;
  /** 原文备注，可选 */
  note?: string;
}

/** 图层项 */
export interface LayerItem {
  id: string;
  shape: ShapeKind;
  /** 画布坐标（本地演示用，SVG 渲染依据） */
  x: number;
  y: number;
  /** 归属页（home page）；被别的页引用时 home 仍指向原页 */
  homePageId: string;
  /** 出处与所在页溯源信息 */
  source: SourceRef;
  label?: string;
}

export type EffectOp = 'show' | 'hide';

/** 一次点选对单个图层项的影响 */
export interface Effect {
  itemId: string;
  op: EffectOp;
  scope: 'inherited' | 'branch';
}

/** 步骤连线（一次点选） */
export interface StepEdge {
  id: string;
  from: string;
  to: string;
  /** 学生看到的点选说明，例如“点选第 2 个圆点” */
  label: string;
  effects: Effect[];
}

/** 步骤节点 */
export interface Step {
  id: string;
  /** null 表示页面根步骤（初始画面） */
  parentId: string | null;
  title: string;
  /**
   * 分支标识：同一步骤属于哪条分支路线。
   * 根步骤与共同步骤为 null（共同路线）；分叉后的步骤各自带 branchId。
   */
  branchId: string | null;
}

/** 页面：基础图层 + 步骤图 */
export interface LecturePage {
  id: string;
  title: string;
  /** 基础图层项 id（页面加载即显示） */
  baseLayerItemIds: string[];
  steps: Step[];
  edges: StepEdge[];
  /** 引用其他页面图层项的 id 列表（参考图层） */
  referencedItemIds?: string[];
}

/** 整份讲义包 */
export interface LectureDeck {
  schemaVersion: 1;
  id: string;
  title: string;
  pages: LecturePage[];
  items: LayerItem[];
}
