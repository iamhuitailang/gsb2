// 核心领域模型
//
// 坐标约定：
//   u —— 材料坐标（未变形坐标）。分段烘过的金属条在未变形时占 u ∈ [0, L0]，
//        不同批次的段沿 u 拼接；测点的"原始身份"就是它所在的 (段编号, 段内坐标)。
//   x —— 世界坐标（演示画面上的实际位置）。夹点把某个材料坐标 u 钉死在固定 x 上。
// 事件与夹点都用材料坐标 u 表达，因此撤回事件、改动生效顺序后，测点身份仍可追踪。

/** 一个批次的原始段定义 */
export interface SegmentDef {
  /** 原始编号，如 'A' */
  id: string;
  label: string;
  /** 原始长度 */
  length: number;
  /** 线膨胀系数（每 1°C 的相对伸缩），仅作批次账面参数展示 */
  alpha: number;
  /** 调色板槽位（颜色跟随实体，不随排名变化） */
  colorSlot: number;
}

/** 温变事件语义 */
export type EventKind =
  | 'strain'
  /** 给定相对伸缩量 ΔL/L，作用于当时长度 */
  | 'absolute'; // 给定绝对伸缩量 Δ，按覆盖截"当时长度"占比摊派

export interface ThermalEvent {
  id: string;
  label: string;
  enabled: boolean;
  /** 覆盖的材料坐标区间 [u0, u1)，可只覆盖部分段、可跨批次拼接点 */
  range: [number, number];
  kind: EventKind;
  /** kind === 'strain' 时使用：相对伸缩量 ΔL/L */
  strain?: number;
  /** kind === 'absolute' 时使用：绝对伸缩量 Δ */
  delta?: number;
  /** 温度变化 ΔT，用于画温变折线 */
  deltaT: number;
}

export interface ClampDef {
  id: string;
  label: string;
  enabled: boolean;
  /** 夹住的材料坐标（测点原始身份），其世界坐标固定为 x = u */
  u: number;
}

/**
 * 当前条上的一截。段被事件边界或夹点切开后，每截仍带着旧编号、
 * 段内起点、全局材料坐标与自己的事件履历。
 */
export interface Piece {
  /** 片段实例编号，如 'A#3' */
  pieceId: string;
  /** 旧编号（所属原始段） */
  segmentId: string;
  segmentLabel: string;
  /** 该截在旧编号内的起点/终点（段内材料坐标） */
  segU0: number;
  segU1: number;
  /** 全局材料坐标 */
  u0: number;
  u1: number;
  originalLength: number;
  /** 当前实际长度 */
  length: number;
  /** 累计相对应变 (length - original) / original */
  strain: number;
  /** 按生效顺序记录的作用事件 id */
  events: string[];
  colorSlot: number;
}

export interface PlacedPiece extends Piece {
  /** 世界坐标起讫 */
  x0: number;
  x1: number;
}

export interface Conflict {
  /** overflow=要求长度超过夹点间距；slack=要求长度不足，留下空隙 */
  kind: 'overflow' | 'slack';
  /** 冲突所在材料区间 */
  u0: number;
  u1: number;
  /** 两夹点间各截要求的实际长度合计 */
  required: number;
  /** 两夹点间距 */
  available: number;
  /** required - available，正为挤压冲突，负为空隙 */
  gap: number;
}

export interface LayoutResult {
  placed: PlacedPiece[];
  conflicts: Conflict[];
  /** 各截当前实际长度之和 */
  totalLength: number;
  /** 画面上最左到最右的跨度（双夹点冲突时可能小于实际长度之和） */
  span: number;
}

/** 一次完整演示的快照，用于两次演示对齐比较 */
export interface Snapshot {
  name: string;
  totalOriginal: number;
  totalLength: number;
  /** 实际生效事件（按当时顺序） */
  eventOrder: string[];
  clamps: { id: string; label: string; u: number }[];
  pieces: Piece[];
  layout: LayoutResult;
  capturedAt: number;
}

/** 两次快照按材料坐标对齐后的一行比较 */
export interface CompareRow {
  u0: number;
  u1: number;
  originalLength: number;
  identityA: string;
  identityB: string;
  slotA: number;
  slotB: number;
  lengthA: number;
  lengthB: number;
  delta: number;
}
