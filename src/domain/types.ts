// 残片与接缝的领域类型。所有长度、记号位置都以方格数（整数）为单位。

/** 边的编号：以残片未旋转时的方位命名。N=上(西→东), E=右(北→南), S=下(西→东), W=左(北→南) */
export type SideId = 'N' | 'E' | 'S' | 'W';
export const SIDE_IDS: SideId[] = ['N', 'E', 'S', 'W'];

/** 记号缺失的缺口（未知区）：记号在该区间内无法辨识，半开区间 [from, to)，单位为格 */
export interface Gap {
  from: number;
  to: number;
}

/** 一段待接边：长度 + 从边头量起的记号位置 + 记号缺口 */
export interface EdgeSpec {
  /** 边的长度（格） */
  length: number;
  /** 能辨识出的记号，位置从边头量起，已排序去重 */
  marks: number[];
  /** 记号缺失区间（当作未知，不能当作“已对上”或“已知空白”） */
  gaps: Gap[];
}

/** 一张残片（花边上剪下来的一段，方格纸上的矩形） */
export interface FragmentSpec {
  id: string;
  label: string;
  /** 宽（西→东，格） */
  width: number;
  /** 高（北→南，格） */
  height: number;
  edges: Record<SideId, EdgeSpec>;
}

/** 残片在方格纸上的摆放：原点（未旋转时西北角）落在 (originX, originY)，rotation 为 0..3 次顺时针 90° */
export interface Pose {
  originX: number;
  originY: number;
  rotation: number;
}

/** 接缝上一个记号的核对结果 */
export type MarkVerdict = 'aligned' | 'contradiction' | 'unknown';

/** 接缝上某一坐标处的逐项核对（同一坐标可能同时记录两边的信息） */
export interface SeamPoint {
  /** 沿接缝的坐标，以 A 边边头为 0 */
  s: number;
  /** A 边在此处是否有已知记号 */
  aMark: boolean;
  /** B 边在此处是否有已知记号 */
  bMark: boolean;
  /** 该点是否落在任一边的缺口内 */
  gap: boolean;
  verdict: MarkVerdict;
}

/** 一种试接摆法的完整核对结果 */
export interface SeamAnalysis {
  /** A 的边 */
  sideA: SideId;
  /** B 的边（边头朝反方向贴合） */
  sideB: SideId;
  /** A 边边头接缝坐标 0 时，B 边边头的接缝坐标（格） */
  offset: number;
  /** 让 B 边正对 A 边所需的顺时针 90° 次数 */
  rotationB: number;
  points: SeamPoint[];
  alignedCount: number;
  contradictionCount: number;
  unknownCount: number;
  /** A 边没有被 B 边覆盖的格数 */
  uncoveredA: number;
  /** B 边没有被 A 边覆盖的格数 */
  uncoveredB: number;
  /** 无间距矛盾（未知不算矛盾） */
  viable: boolean;
  /** 至少有一对记号真正对齐（不是全靠未知糊过去） */
  hasAlignment: boolean;
}

/** 已确认的接缝 */
export interface ConfirmedSeam {
  id: string;
  fragmentA: string;
  fragmentB: string;
  sideA: SideId;
  sideB: SideId;
  offset: number;
  rotationB: number;
  /** 确认时记录的对齐记号数，方便列表展示 */
  alignedCount: number;
}
