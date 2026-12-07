// 纯函数引擎：场次状态全部由「事件日志」派生，不保存任何可变现场状态。
// 两条分叉各自拿着自己的事件流独立派生，完成状态不可能串到另一条。

import type {
  RehearsalEvent,
  Script,
  ScriptLine,
  Trigger,
} from './types';

export interface LineView {
  line: ScriptLine;
  /** 被移除（留在回顾里，但不参加新场次） */
  removed: boolean;
  /** 当前有效的说出次数（说 - 撤，下限 0） */
  activeCount: number;
  /** 历史上说过（含已撤/失据），用于场次回顾 */
  everSpoken: boolean;
  /** 有效说出：说过、未移除、且触发依据当前仍成立 */
  grounded: boolean;
  /** 说过但依据已被撤掉（悬空，不计完成、不再替别人触发） */
  orphaned: boolean;
  /** 现在允许说 */
  available: boolean;
  /** 不能说的结构化原因（available 为空时给出） */
  block: BlockReason | null;
}

export type BlockReason =
  | { kind: 'removed' }
  | { kind: 'already' }
  | { kind: 'waiting-all'; missing: string[] }
  | { kind: 'waiting-any'; candidates: string[] }
  | { kind: 'waiting-group'; groupId: string; members: string[] }
  | { kind: 'prereq-removed'; lineId: string }
  | { kind: 'cycle'; path: string[] };

export interface SceneState {
  script: Script;
  views: Map<string, LineView>;
  /** 检测到的互相等待环（线上的台词 id 顺序成环） */
  cycles: string[][];
}

export interface MissingLine {
  lineId: string;
  reason: BlockReason;
}

export interface Completion {
  mandatoryLive: number;
  done: string[];
  missing: MissingLine[];
  removedMandatory: string[];
  allDone: boolean;
}

/** 从事件流重放出现场的原始计数 */
function replay(events: RehearsalEvent[]) {
  const removed = new Set<string>();
  const counts = new Map<string, number>();
  const everSpoken = new Set<string>();

  for (const e of events) {
    const cur = counts.get(e.lineId) ?? 0;
    switch (e.type) {
      case 'speak':
        counts.set(e.lineId, cur + 1);
        everSpoken.add(e.lineId);
        break;
      case 'retract':
        counts.set(e.lineId, Math.max(0, cur - 1));
        break;
      case 'remove':
        removed.add(e.lineId);
        break;
      case 'restore':
        removed.delete(e.lineId);
        break;
    }
  }
  return { removed, counts, everSpoken };
}

function isSaid(counts: Map<string, number>, id: string) {
  return (counts.get(id) ?? 0) > 0;
}

/** 触发条件是否被一组「有效说出」的台词满足 */
function triggerSatisfied(
  trigger: Trigger,
  grounded: Set<string>,
  script: Script,
): { ok: boolean; missing: string[]; candidates: string[]; groupMembers: string[] } {
  switch (trigger.kind) {
    case 'start':
      return { ok: true, missing: [], candidates: [], groupMembers: [] };
    case 'after': {
      const missing = trigger.lineIds.filter((id) => !grounded.has(id));
      return { ok: missing.length === 0, missing, candidates: [], groupMembers: [] };
    }
    case 'anyOf': {
      const hit = trigger.lineIds.some((id) => grounded.has(id));
      return { ok: hit, missing: [], candidates: trigger.lineIds, groupMembers: [] };
    }
    case 'group': {
      const members = script.lines
        .filter((l) => l.groupId === trigger.groupId)
        .map((l) => l.id);
      const hit = members.some((id) => grounded.has(id));
      return { ok: hit, missing: [], candidates: [], groupMembers: members };
    }
  }
}

/** 在「未有效说出且未移除」的台词之间构造等待图，找出互相等待的环 */
function detectCycles(
  script: Script,
  removed: Set<string>,
  grounded: Set<string>,
): string[][] {
  const blocked = script.lines.filter(
    (l) => !removed.has(l.id) && !grounded.has(l.id),
  );
  const blockedIds = new Set(blocked.map((l) => l.id));
  const edges = new Map<string, string[]>();

  for (const line of blocked) {
    const t = line.trigger;
    let deps: string[] = [];
    if (t.kind === 'after') deps = t.lineIds;
    else if (t.kind === 'anyOf') deps = t.lineIds;
    else if (t.kind === 'group')
      deps = script.lines.filter((l) => l.groupId === t.groupId).map((l) => l.id);
    edges.set(
      line.id,
      deps.filter((id) => blockedIds.has(id) && !grounded.has(id)),
    );
  }

  const cycles: string[][] = [];
  const seen = new Set<string>();
  const stack: string[] = [];
  const onStack = new Set<string>();

  const normalize = (cycle: string[]) => {
    let min = 0;
    for (let i = 1; i < cycle.length; i++) if (cycle[i] < cycle[min]) min = i;
    return cycle.slice(min).concat(cycle.slice(0, min));
  };

  const dfs = (id: string) => {
    seen.add(id);
    stack.push(id);
    onStack.add(id);
    for (const next of edges.get(id) ?? []) {
      if (!seen.has(next)) dfs(next);
      else if (onStack.has(next)) {
        const cycle = normalize(stack.slice(stack.indexOf(next)));
        const key = cycle.join('>');
        if (!cycles.some((c) => c.join('>') === key)) cycles.push(cycle);
      }
    }
    stack.pop();
    onStack.delete(id);
  };

  for (const id of blockedIds) if (!seen.has(id)) dfs(id);
  return cycles;
}

/** 由事件流派生完整场次状态 */
export function deriveState(script: Script, events: RehearsalEvent[]): SceneState {
  const { removed, counts, everSpoken } = replay(events);

  // 不动点求「有效说出」：依据被撤的台词会逐级悬空
  const grounded = new Set<string>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const line of script.lines) {
      if (grounded.has(line.id) || removed.has(line.id)) continue;
      if (!isSaid(counts, line.id)) continue;
      const { ok } = triggerSatisfied(line.trigger, grounded, script);
      if (ok) {
        grounded.add(line.id);
        changed = true;
      }
    }
  }

  const cycles = detectCycles(script, removed, grounded);
  const cycleOf = new Map<string, string[]>();
  for (const c of cycles) for (const id of c) cycleOf.set(id, c);

  const views = new Map<string, LineView>();
  for (const line of script.lines) {
    const activeCount = counts.get(line.id) ?? 0;
    const said = activeCount > 0;
    const isRemoved = removed.has(line.id);
    const isGrounded = grounded.has(line.id);
    const sat = triggerSatisfied(line.trigger, grounded, script);

    let block: BlockReason | null = null;
    if (isRemoved) {
      block = { kind: 'removed' };
    } else if (said && !line.repeatable) {
      block = { kind: 'already' };
    } else if (cycleOf.has(line.id)) {
      block = { kind: 'cycle', path: cycleOf.get(line.id)! };
    } else if (!sat.ok) {
      const t = line.trigger;
      if (t.kind === 'after') {
        const removedPrereq = t.lineIds.find((id) => removed.has(id));
        block = removedPrereq
          ? { kind: 'prereq-removed', lineId: removedPrereq }
          : { kind: 'waiting-all', missing: sat.missing };
      } else if (t.kind === 'anyOf') {
        block = { kind: 'waiting-any', candidates: sat.candidates };
      } else if (t.kind === 'group') {
        block = { kind: 'waiting-group', groupId: t.groupId, members: sat.groupMembers };
      }
    }

    views.set(line.id, {
      line,
      removed: isRemoved,
      activeCount,
      everSpoken: everSpoken.has(line.id),
      grounded: isGrounded,
      orphaned: said && !isRemoved && !isGrounded,
      available: !isRemoved && block === null,
      block,
    });
  }

  return { script, views, cycles };
}

/** 完成态：必说提示的完成 / 遗漏 / 移除，以及每条遗漏当前可追出的原因 */
export function deriveCompletion(state: SceneState): Completion {
  const done: string[] = [];
  const missing: MissingLine[] = [];
  const removedMandatory: string[] = [];

  for (const line of state.script.lines) {
    if (!line.mandatory) continue;
    const v = state.views.get(line.id)!;
    if (v.removed) removedMandatory.push(line.id);
    else if (v.grounded) done.push(line.id);
    else missing.push({ lineId: line.id, reason: v.block ?? { kind: 'waiting-all', missing: [] } });
  }

  return {
    mandatoryLive: done.length + missing.length,
    done,
    missing,
    removedMandatory,
    allDone: missing.length === 0,
  };
}

/**
 * 撤下一句前的影响预检：加上一次 retract 后，哪些已有效说出的台词会逐级失去依据。
 * 第一项是被撤的那句本身，其余是被连带悬空的后续。
 */
export function retractionPreview(
  script: Script,
  events: RehearsalEvent[],
  lineId: string,
): string[] {
  const before = deriveState(script, events);
  const simulated = [
    ...events,
    { id: '__preview_retract__', type: 'retract' as const, lineId },
  ];
  const after = deriveState(script, simulated);
  const affected: string[] = [];
  for (const line of script.lines) {
    const b = before.views.get(line.id)!;
    const a = after.views.get(line.id)!;
    if (b.grounded && !a.grounded) affected.push(line.id);
  }
  return affected;
}

/** 动作合法性：只允许说当前 available 的台词 */
export function canSpeak(state: SceneState, lineId: string): boolean {
  return state.views.get(lineId)?.available ?? false;
}

export function newEventId(): string {
  return crypto.randomUUID();
}
