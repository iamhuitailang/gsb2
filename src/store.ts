import type { ScreenMode, SubtitleVersion } from './types';
import { VERSION_A, VERSION_B } from './data';
import { schedule } from './scheduler';

export interface AppState {
  versions: Record<string, SubtitleVersion>;
  activeVersionId: string;
  /** diff 对比时选择的另一个版本；null 表示不对比 */
  compareVersionId: string | null;
  mode: ScreenMode;
  selectedCueId: string | null;
  clock: number;
  playing: boolean;
}

export function createStore(initial?: Partial<AppState>) {
  let state: AppState = {
    versions: {
      A: structuredClone(VERSION_A),
      B: structuredClone(VERSION_B),
    },
    activeVersionId: 'A',
    compareVersionId: null,
    mode: 'wide',
    selectedCueId: null,
    clock: 0,
    playing: false,
    ...initial,
  };

  const listeners = new Set<() => void>();

  return {
    get(): AppState {
      return state;
    },
    set(patch: Partial<AppState>): void {
      state = { ...state, ...patch };
      listeners.forEach((fn) => fn());
    },
    /** 只更新播放时钟，不触发整体重渲染（由播放循环单独驱动预览/游标） */
    setClock(clock: number, playing?: boolean): void {
      state = { ...state, clock, ...(playing === undefined ? {} : { playing }) };
    },
    updateActiveVersion(mutate: (v: SubtitleVersion) => SubtitleVersion): void {
      const current = state.versions[state.activeVersionId];
      const next = mutate(current);
      state = {
        ...state,
        versions: { ...state.versions, [state.activeVersionId]: next },
      };
      listeners.forEach((fn) => fn());
    },
    subscribe(fn: () => void): () => void {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    scheduleActive() {
      const v = state.versions[state.activeVersionId];
      return schedule(v.cues, state.mode);
    },
    scheduleVersion(id: string) {
      const v = state.versions[id];
      return schedule(v.cues, state.mode);
    },
  };
}

export type Store = ReturnType<typeof createStore>;
