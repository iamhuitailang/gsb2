/** 说话人：从小样固定取，不做识别 */
export type Speaker = 'A' | 'B';

/** 单个词（字/词级时间戳，中文按词切分） */
export interface Word {
  id: string;
  text: string;
  start: number;
  end: number;
}

/** 锁：可以只锁位置、只锁内容，或全锁 */
export interface CueLock {
  /** 锁定工作起止与泳道（时间轴位置） */
  position: boolean;
  /** 锁定文本/词内容（禁止剪开、切词） */
  content: boolean;
}

/** 一条字幕 */
export interface Cue {
  id: string;
  speaker: Speaker;
  /** 源稿时间（虚构小样的原始时间，任何编辑都不允许修改） */
  sourceStart: number;
  sourceEnd: number;
  /** 工作时间：剪开/拖动后的实际排布时间，调度只看这两个值 */
  start: number;
  end: number;
  words: Word[];
  /** 手工指定的同刻上下位置；null 表示由调度器自动分配 */
  laneOverride: 0 | 1 | null;
  minVisibleMs: number;
  lock: CueLock;
}

/** 一个字幕版本 */
export interface SubtitleVersion {
  id: string;
  label: string;
  cues: Cue[];
  /** 小样总时长（毫秒） */
  duration: number;
}

/** 屏幕模式：宽屏最多两行，窄屏最多一行 */
export type ScreenMode = 'wide' | 'narrow';

/** 冲突类型 */
export type ConflictType =
  | 'deferred' // 到点想入屏，但没有空行，被推迟
  | 'dropped' // 一直排不上，整条被挤掉
  | 'collision' // 手工固定的泳道被别人占了，抢行
  | 'min-duration'; // 实际可见时长低于该条设定的最短可见时长

export interface Conflict {
  type: ConflictType;
  cueId: string;
  /** 一句话说明 */
  message: string;
  /** 复核跳转时间点（毫秒） */
  at: number;
  /** 相关的其它字幕（占用者 / 遮挡者） */
  blockerCueIds?: string[];
  /** 下一处能补显的时刻（毫秒）；没有则为 null */
  nextFreeAt?: number | null;
  /** 实际可见时长，仅 min-duration 使用 */
  actualMs?: number;
}

/** 一条字幕的实际可见片段 */
export interface VisibleSegment {
  cueId: string;
  start: number;
  end: number;
  lane: 0 | 1;
}

export interface ScheduleResult {
  segments: VisibleSegment[];
  conflicts: Conflict[];
  laneCount: 1 | 2;
}

/** diff 发现的问题 */
export type DiffType = 'missing-word' | 'cover';

export interface DiffFinding {
  type: DiffType;
  cueId: string;
  at: number;
  message: string;
  /** 遮挡句，仅 cover 使用 */
  blockerCueId?: string;
  /** 问题出现在哪个版本（按该版本的实际可见性判定） */
  inVersion: string;
}
