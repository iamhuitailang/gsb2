// 分叉分析：两条演练各自独立派生状态，找出分叉后第一次让「遗漏集合」产生分歧的动作。
// 两条分支的完成态分别由各自事件流算出，互不读取，因此不可能串状态。

import { deriveCompletion, deriveState } from './engine';
import type { Rehearsal, RehearsalEvent, Script } from './types';

export interface DivergencePoint {
  /** 自分叉点起已处理的动作数 */
  stepFromFork: number;
  /** 该步两条分支分别做了什么（较短的一条可能为空） */
  eventA: RehearsalEvent | null;
  eventB: RehearsalEvent | null;
  /** 此刻只有 A 遗漏的必说句 */
  onlyInA: string[];
  /** 此刻只有 B 遗漏的必说句 */
  onlyInB: string[];
}

export interface DivergenceResult {
  /** 共享前缀长度（前 N 个动作完全相同） */
  forkPrefixLength: number;
  point: DivergencePoint | null;
  finalMissingA: string[];
  finalMissingB: string[];
  removedOnlyA: string[];
  removedOnlyB: string[];
}

function sameAction(a: RehearsalEvent, b: RehearsalEvent): boolean {
  return a.type === b.type && a.lineId === b.lineId;
}

function missingIds(script: Script, events: RehearsalEvent[]) {
  const completion = deriveCompletion(deriveState(script, events));
  return {
    missing: new Set(completion.missing.map((m) => m.lineId)),
    removed: new Set(completion.removedMandatory),
  };
}

function diff(a: Set<string>, b: Set<string>): string[] {
  return [...a].filter((x) => !b.has(x));
}

export function analyzeDivergence(
  script: Script,
  a: Rehearsal,
  b: Rehearsal,
): DivergenceResult {
  let k = 0;
  const minLen = Math.min(a.events.length, b.events.length);
  while (k < minLen && sameAction(a.events[k], b.events[k])) k++;

  const finalA = missingIds(script, a.events);
  const finalB = missingIds(script, b.events);

  let point: DivergencePoint | null = null;
  // 逐条动作推进较短能对齐的步数，比较每一步两个前缀的遗漏集合
  const maxLen = Math.max(a.events.length, b.events.length);
  for (let i = k; i < maxLen; i++) {
    const prefixA = a.events.slice(0, i + 1);
    const prefixB = b.events.slice(0, i + 1);
    const ma = missingIds(script, prefixA).missing;
    const mb = missingIds(script, prefixB).missing;
    const onlyInA = diff(ma, mb);
    const onlyInB = diff(mb, ma);
    if (onlyInA.length || onlyInB.length) {
      point = {
        stepFromFork: i - k + 1,
        eventA: a.events[i] ?? null,
        eventB: b.events[i] ?? null,
        onlyInA,
        onlyInB,
      };
      break;
    }
  }

  return {
    forkPrefixLength: k,
    point,
    finalMissingA: [...finalA.missing],
    finalMissingB: [...finalB.missing],
    removedOnlyA: diff(finalA.removed, finalB.removed),
    removedOnlyB: diff(finalB.removed, finalA.removed),
  };
}
