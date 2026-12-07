import { DEFAULT_COLLISION_TOL, DEFAULT_PROBE_WIDTH_THIN, STORAGE_KEY } from './geometry/constants.ts';
import { builtinSymbols, makeUserSymbol } from './symbols.ts';
import type { AppState, ProbeConfig } from './types.ts';

export function defaultProbe(): ProbeConfig {
  return {
    width: DEFAULT_PROBE_WIDTH_THIN,
    speed: 20, // 格单位/秒
    viewAngleDeg: 25,
    step: 0.5,
    collisionTol: DEFAULT_COLLISION_TOL,
  };
}

export function defaultState(): AppState {
  const syms = builtinSymbols();
  return {
    version: 1,
    symbols: syms,
    activeSymbolId: syms[0].id,
    probe: defaultProbe(),
    lastPath: null,
    testDirsDeg: [0, 90],
  };
}

/** 从 localStorage 恢复;版本不符或数据损坏时回退到默认状态 */
export function loadState(): AppState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    const parsed = JSON.parse(raw) as AppState;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.symbols)) return defaultState();
    // 合并内置库:新版本若新增内置图样,自动补齐
    const builtins = builtinSymbols();
    const have = new Set(parsed.symbols.map((s) => s.id));
    for (const b of builtins) if (!have.has(b.id)) parsed.symbols.push(b);
    if (!parsed.symbols.some((s) => s.id === parsed.activeSymbolId)) {
      parsed.activeSymbolId = parsed.symbols[0].id;
    }
    parsed.probe = { ...defaultProbe(), ...parsed.probe };
    parsed.testDirsDeg = parsed.testDirsDeg?.length ? parsed.testDirsDeg : defaultState().testDirsDeg;
    return parsed;
  } catch {
    return defaultState();
  }
}

export function saveState(state: AppState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // 存储被禁用(隐私模式等)时静默降级,不影响模拟本身
  }
}

export function exportJSON(state: AppState): string {
  return JSON.stringify(state, null, 2);
}

export function importJSON(text: string): AppState {
  const parsed = JSON.parse(text) as AppState;
  if (parsed.version !== 1 || !Array.isArray(parsed.symbols)) {
    throw new Error('文件版本不识别,无法导入');
  }
  return parsed;
}

/** 新建自定义图样并切换为当前编辑对象 */
export function addBlankSymbol(state: AppState, size: number): AppState {
  const sym = makeUserSymbol(size);
  return { ...state, symbols: [...state.symbols, sym], activeSymbolId: sym.id };
}
