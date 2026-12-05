/**
 * 全局共享类型与常量。
 * 所有时间在 UI 层用毫秒展示，DSP 层一律使用采样帧（sample frame）。
 */

export const SAMPLE_RATE = 22050;
/** 主示例时长（秒） */
export const MAIN_DURATION_S = 8;
/** 背景候选段时长（秒） */
export const CANDIDATE_DURATION_S = 1.2;
/** 校验小样时长（秒） */
export const VERIFY_DURATION_S = 4;

/** 事件类型：脉冲 / 隐藏事件（候选段里不应被复制的东西） */
export type EventKind = 'pulse' | 'hidden';

export interface AudioEvent {
  /** 事件中心时刻（采样帧） */
  frame: number;
  /** 事件半宽（采样帧），用于碰撞检测与绘制标记 */
  halfWidth: number;
  kind: EventKind;
  /** 峰值幅度，用于绘制与检测展示 */
  peak: number;
  label: string;
}

export interface AudioClip {
  name: string;
  sampleRate: number;
  /** 单声道采样，长度 = durationS * sampleRate */
  samples: Float32Array;
  /** 该片段内已知的事件（候选段可能含隐藏事件） */
  events: AudioEvent[];
}

/** 主示例中的背景候选段（安静段落） */
export interface Candidate {
  id: 'A' | 'B';
  /** 在主示例中的起始帧 */
  startFrame: number;
  /** 段长（帧） */
  length: number;
  /** 该候选段自身的事件列表（从主示例事件映射，坐标为局部帧） */
  events: AudioEvent[];
}

export type SegmentKind = 'original' | 'copied' | 'blend';

export interface FillSegment {
  kind: SegmentKind;
  /** 成品缓冲中的起止帧（左闭右开） */
  startFrame: number;
  endFrame: number;
  /** 当 kind 为 copied/blend 时，对应源样段中的帧范围 */
  sourceStartFrame?: number;
  sourceEndFrame?: number;
}

export interface SeamMetrics {
  /** 接缝位置（成品缓冲帧），即缺口边界 */
  frame: number;
  side: 'left' | 'right';
  /** 接入前（缺口外侧原信号）RMS */
  outsideRms: number;
  /** 接入后（填入背景）RMS */
  fillRms: number;
  /** dB 差（正值表示外侧更响） */
  rmsDeltaDb: number;
  /** 接入前低/高频带能量（线性功率） */
  outsideLow: number;
  outsideHigh: number;
  /** 接入后低/高频带能量 */
  fillLow: number;
  fillHigh: number;
  /** 频带能量比差（dB），正值表示外侧低频占比更高 */
  bandRatioDeltaDb: number;
  /** 渐变完成后接缝中心的残余 RMS（越小越平滑） */
  postBlendRms: number;
}

export interface CollisionInfo {
  crossfadeFrames: number;
  crossfadeMs: number;
  /** 该碰撞检查对应的接缝侧 */
  side: 'left' | 'right';
  collided: boolean;
  /** 被渐变覆盖的邻近事件 */
  events: AudioEvent[];
}

/** 一次填补的完整配置；configSignature 用于判断旧检查结果是否过期 */
export interface FillConfig {
  gapStartFrame: number;
  gapEndFrame: number;
  candidateId: 'A' | 'B';
  /** 复制起点（候选段局部帧） */
  sourceStartFrame: number;
  crossfadeFrames: number;
}

export interface FillResult {
  config: FillConfig;
  /** 配置签名：任一参数变化都会改变，旧结果据此判过期 */
  signature: string;
  output: Float32Array;
  segments: FillSegment[];
  /** 实际从源样段取出的帧范围（含渐变用到的外延部分） */
  copiedSourceStart: number;
  copiedSourceEnd: number;
  seams: SeamMetrics[];
  collisions: CollisionInfo[];
}

export interface DetectedEvent {
  /** 相对片段起点的局部帧 */
  frame: number;
  halfWidth: number;
  rmsDb: number;
  flux: number;
  knownKind: EventKind | null;
}
