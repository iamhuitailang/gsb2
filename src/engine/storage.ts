// 本地持久化：保存演练事件流（事实来源）+ 派生的完成态与待说原因快照。
// 刷新后直接重放事件流即可完整还原，完成态/原因由引擎重新派生，保证不漂移。

import type { Rehearsal } from './types';

const KEY = 'whiteboard-rehearsal:v1';

export interface PersistShape {
  version: 1;
  savedAt: number;
  rehearsals: Rehearsal[];
}

export function loadRehearsals(): Rehearsal[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const data = JSON.parse(raw) as PersistShape;
    if (data.version !== 1 || !Array.isArray(data.rehearsals)) return [];
    return data.rehearsals;
  } catch {
    return [];
  }
}

export function saveRehearsals(rehearsals: Rehearsal[]): void {
  const payload: PersistShape = {
    version: 1,
    savedAt: Date.now(),
    rehearsals,
  };
  localStorage.setItem(KEY, JSON.stringify(payload));
}

export function clearStorage(): void {
  localStorage.removeItem(KEY);
}
