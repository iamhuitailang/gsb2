/**
 * 符号旗演练面板的领域类型。
 *
 * 物理模型（简化规则，全部写在引擎里，不控制任何真实装置）：
 * - 杆 pole：带编号的杆，每根杆上有若干带编号的环 ring（系点）。
 * - 环 ring：一个环只有一个“锁紧位” lockSlot；多根绳可以从同一环穿过
 *   （路径经过 / pass-through），但同一时刻最多一根绳在该环占用锁紧位。
 * - 绳 rope：有总长 length，两端 A、B；每端可以处于被拿起（held）状态。
 *   每个动作消耗一定绳长，剩余长度按绳整体记账，并在每一步留快照。
 * - 段 segment：绳的一端从当前所在位置到目标环之间被用掉的那截，
 *   用 `ropeId/end/at->target` 标识。一个段同时只能被一个“系紧”占用；
 *   “过孔”只产生路径占用，不占锁紧位，也不锁定段。
 */

export type RopeEnd = 'A' | 'B';

/** 四类基本动作：拿起、过孔、系紧、放松 */
export type ActionType = 'pickup' | 'pass' | 'tie' | 'loosen';

export interface Action {
  type: ActionType;
  /** 操作序号由引擎按执行顺序填写 */
  seq?: number;
  /** 绳编号 */
  ropeId: string;
  /** 拿起/过孔/系紧时使用的绳端；放松动作不需要 */
  end?: RopeEnd;
  /** 目标杆（pickup 不需要） */
  poleId?: string;
  /** 目标环号，即环在杆上的 1 起编号（pickup 不需要） */
  ringNo?: number;
}

/** 一条路径占用：某根绳的一端从某环穿过，但不占锁紧位 */
export interface RingPath {
  ropeId: string;
  end: RopeEnd;
  /** 该次过孔产生的段标识 */
  segmentId: string;
  /** 第几步穿过的 */
  seq: number;
}

/** 环（系点）的运行时状态 */
export interface RingState {
  poleId: string;
  ringNo: number;
  /** 正在穿过这一环的所有路径（可多根绳并存） */
  paths: RingPath[];
  /** 锁紧位占用；null 表示锁位空着（路径可以照常经过） */
  lock: {
    ropeId: string;
    end: RopeEnd;
    segmentId: string;
    seq: number;
  } | null;
}

export interface RopeRuntime {
  id: string;
  kind: 'long' | 'short';
  length: number;
  /** 已消耗绳长（剩余 = length - used） */
  used: number;
  heldEnd: RopeEnd | null;
  /** 每一端最后停留的环引用；null 表示还在绳盘/未穿出 */
  endAt: Record<RopeEnd, RingRef | null>;
}

export interface RingRef {
  poleId: string;
  ringNo: number;
}

/** 一个绳段的运行时记账：过孔登记路径，系紧登记 tieSeqs；同端同时只允许一个活动系紧 */
export interface SegmentRuntime {
  segmentId: string;
  ropeId: string;
  end: RopeEnd;
  /** 哪些步骤的过孔产生/经过了它 */
  passSeqs: number[];
  /** 在这段上做过系紧的步骤号（放松后历史仍保留，当前是否活动查环锁） */
  tieSeqs: number[];
}

export interface Snapshot {
  stepIndex: number;
  poles: Record<string, { id: string; label: string; ringCount: number }>;
  rings: Record<string, RingState>;
  ropes: Record<string, RopeRuntime>;
  segments: Record<string, SegmentRuntime>;
  /** 当前拿在手里的绳端（每根绳最多一个端，多根绳可同时在手） */
  held: Array<{ ropeId: string; end: RopeEnd }>;
}

/** 执行结果里每一步的完整记录，动作前后的系点关系都在这里 */
export interface StepRecord {
  seq: number;
  action: Action;
  notation: string;
  ok: boolean;
  errorCode: ErrorCode | null;
  message: string;
  before: Snapshot;
  after: Snapshot;
  /** 本步涉及的段（过孔/系紧时） */
  segmentId?: string;
  /**
   * 中间改端之后，后续引用了被改端的动作会被标记。
   * flags 给出标记原因，正常步骤为空数组。
   */
  flags: StepFlag[];
}

export interface StepFlag {
  kind: 'END_SWITCHED_REF' | 'STALE_AFTER_FAILED_AMEND';
  detail: string;
}

export type ErrorCode =
  | 'ROPE_NOT_FOUND'
  | 'POLE_NOT_FOUND'
  | 'RING_NOT_FOUND'
  | 'END_REQUIRED'
  | 'ALREADY_PICKED'
  | 'NOT_PICKED_UP'
  | 'NOT_PASSED_RING'
  | 'ALREADY_LOCKED'
  | 'LOCK_SLOT_TAKEN'
  | 'SEGMENT_BUSY'
  | 'NOT_LOCKED_HERE'
  | 'ROPE_TOO_SHORT';

export class RuleError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = 'RuleError';
    this.code = code;
  }
}

/** 环的查询视图：锁紧位 vs 路径经过一目了然，并能查是谁在用 */
export interface RingUsage {
  poleId: string;
  ringNo: number;
  lockSlotFree: boolean;
  lockedBy: { ropeId: string; end: RopeEnd; seq: number } | null;
  passThrough: Array<{ ropeId: string; end: RopeEnd; seq: number; segmentId: string }>;
}
