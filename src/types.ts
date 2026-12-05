// 共享类型定义：截面折线、单排瓦参数、搭接参数、区间分析结果

/**
 * 单波截面折线顶点。
 * x 为波内局部坐标，范围 0..pitch（折线按 x 升序，自动补齐成首尾闭合的周期）；
 * y 为中线高度，波谷取 0、波峰取正值。
 */
export interface ProfilePoint {
  x: number;
  y: number;
}

/** 一排波形瓦的完整描述（中线几何） */
export interface RowConfig {
  /** 显示名称 */
  label: string;
  /** 波距：一个完整波形的水平长度 */
  pitch: number;
  /**
   * 长尺起点：x = startX 处对应折线局部相位 0。
   * 裁中段时此值不变，因此相位保持，不会一裁就从波峰开始。
   */
  startX: number;
  /** 单波截面折线（0..pitch 内） */
  shape: ProfilePoint[];
  /** 左裁切坐标（长尺坐标） */
  cutLeft: number;
  /** 右裁切坐标（长尺坐标） */
  cutRight: number;
  /** 中线基准高度（厚度带沿中线对称展开） */
  baseY: number;
  /** 材料厚度，0 表示数学零厚度 */
  thickness: number;
  /** 翻面：沿水平轴镜像（y → -y），x 方向仍按原长尺计，不做水平反转 */
  flipped: boolean;
}

/** 搭接（重叠段）参数 */
export interface OverlapConfig {
  /** 共享长尺上的重叠段左端 */
  left: number;
  /** 重叠段右端 */
  right: number;
  /** 下排（B）相对上排（A）的水平错位（沿长尺平移，保持原相位） */
  shift: number;
  /** 垂直抬升：B 整体相对其 baseY 的抬高量 */
  lift: number;
}

/** 贴合判定参数 */
export interface ContactConfig {
  /** “算是贴合”的容差：间隙 <= tolerance 即判为贴合 */
  tolerance: number;
}

/** 一个区间的贴合状态 */
export type SegmentKind = 'contact' | 'penetrate' | 'gap';

/** 共享水平尺上的分析区间 */
export interface Segment {
  from: number;
  to: number;
  kind: SegmentKind;
  /** 区间内间隙最小值（负值代表穿入） */
  minGap: number;
  /** 区间内间隙最大值 */
  maxGap: number;
}

/** 固定搭接点搜索得到的并列错位方案 */
export interface ShiftCandidate {
  /** 建议的 B 水平错位 */
  shift: number;
  /** 全段评分：穿入总长度优先，其次间隙总量，越小越好 */
  score: number;
  /** 全段穿入（负间隙）总长度 */
  penetrateLength: number;
  /** 全段间隙（超过容差部分）总长度 */
  gapLength: number;
  /** 贴合总长度 */
  contactLength: number;
  /** 最深冲突（最负间隙）的位置 */
  worstX: number;
  /** 最深冲突的间隙值（负 = 穿入深度） */
  worstGap: number;
  /** 固定点处的实际间隙 */
  anchorGap: number;
}
