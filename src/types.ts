/**
 * 领域模型。
 *
 * 坐标约定（简化的单位制，约等于厘米）：
 * - 世界坐标 (x, y, z)：光源在 z=0，幕布平面在 z=D（screen.distance）。
 *   剪影片位于 0 < z < D，是平行于幕布的平面薄片，每个形只有一个 z 值。
 * - 幕布平面坐标 (u, v)：u 横、v 竖，原点在幕布中心；幕布范围
 *   |u| ≤ screen.width/2，|v| ≤ screen.height/2。
 * - 俯视图只画 (x, z) 两个轴；幕上像画 (u, v)。
 *
 * 简化成像规则（中心投影，见 projection.ts）：
 *   k = D / pz，幕上坐标 = L + (P − L)·k。
 * 形越靠近光源（pz 越小），k 越大、影子越大；贴在幕上（pz = D）时 k = 1，等大。
 */

export interface Vec2 {
  x: number;
  y: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** 关键帧之间的过渡方式：等速插值，或保持到下一拍（阶跃）。 */
export type InterpMode = 'linear' | 'step';

/** 一拍上的关键帧：后台站位 + 片形自身缩放（用于「正好重合」小样）。 */
export interface Keyframe {
  beat: number;
  x: number;
  y: number;
  z: number;
  shapeScale: number;
}

export interface Piece {
  id: string;
  name: string;
  /** 多边形本地顶点（以 0,0 为中心），单位与世界坐标一致。 */
  shape: Vec2[];
  color: string;
  hidden: boolean;
  /** 关键帧按 beat 升序，至少一帧。 */
  keyframes: Keyframe[];
  interp: InterpMode;
}

export interface Screen {
  /** 幕布到光源的距离 D。 */
  distance: number;
  /** 幕布宽（u 方向总跨度）。 */
  width: number;
  /** 幕布高（v 方向总跨度）。 */
  height: number;
}

export interface Scene {
  pieces: Piece[];
  light: Vec3;
  screen: Screen;
  totalBeats: number;
}

/** 某个时间点采样出的形位姿。 */
export interface SampledPiece {
  id: string;
  x: number;
  y: number;
  z: number;
  shapeScale: number;
}

/** 幕上成像用到的帧数据，全部由 buildFrame 在无 DOM 环境下算好。 */
export interface FramePiece extends SampledPiece {
  name: string;
  color: string;
  hidden: boolean;
  /** 中心投影缩放系数 k = D / z。 */
  scale: number;
  /** 幕上完整投影多边形（未裁切，可能落在幕外）。 */
  projected: Vec2[];
  /** 与幕布矩形相交后的可见部分；完全在幕外时为空数组。 */
  clipped: Vec2[];
  /** 有任意顶点（或面积）落在幕布外。 */
  offScreen: boolean;
  /** 落在幕外的顶点，供渲染侧画菱形标记。 */
  outsidePoints: Vec2[];
  /** 外接矩形（投影多边形）。 */
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
}

export interface Frame {
  time: number;
  light: Vec3;
  screen: Screen;
  pieces: FramePiece[];
}

/** 点查得到的单层覆盖信息。 */
export interface StackEntry {
  pieceId: string;
  name: string;
  color: string;
  z: number;
  scale: number;
  hidden: boolean;
}

export interface OverlapPair {
  frontId: string;
  backId: string;
  frontName: string;
  backName: string;
  /** 后片被盖住的面积估算（幕上坐标单位²）。 */
  coveredArea: number;
}
