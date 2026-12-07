// 白板流程剧本排演 —— 领域类型定义

/** 场上角色（内置三位） */
export interface Character {
  id: string;
  name: string;
  color: string;
}

/**
 * 触发条件：一句台词在什么情况下才「放开」可被说出。
 * - start    开场即可说，允许演员抢先
 * - after    必须等听到指定的全部句子
 * - anyOf    听到指定句子中的任意一句
 * - group    同组（可接替的同类句）中任一句被说过
 */
export type Trigger =
  | { kind: 'start' }
  | { kind: 'after'; lineIds: string[] }
  | { kind: 'anyOf'; lineIds: string[] }
  | { kind: 'group'; groupId: string };

/** 可接替的同类句分组 */
export interface LineGroup {
  id: string;
  label: string;
}

/** 一句台词（提示） */
export interface ScriptLine {
  id: string;
  characterId: string;
  text: string;
  trigger: Trigger;
  /** 必说提示：结束时仍没说就算遗漏 */
  mandatory: boolean;
  /** 是否可重复说 */
  repeatable: boolean;
  /** 所属同类句分组（同组任一句被说即算该组被接替） */
  groupId?: string;
}

export interface Script {
  id: string;
  title: string;
  description: string;
  characters: Character[];
  groups: LineGroup[];
  lines: ScriptLine[];
}

/** 一次演练里发生的动作，事件日志是唯一事实来源 */
export type EventType = 'speak' | 'retract' | 'remove' | 'restore';

export interface RehearsalEvent {
  id: string;
  type: EventType;
  lineId: string;
}

export interface ForkPointer {
  rehearsalId: string;
  /** 共享前缀的最后一个事件下标（-1 表示从空场次分叉） */
  eventIndex: number;
  label: string;
}

/** 一次演练 = 某个剧本 + 一条不可变事件流 */
export interface Rehearsal {
  id: string;
  scriptId: string;
  name: string;
  events: RehearsalEvent[];
  createdAt: number;
  forkedFrom?: ForkPointer;
}
