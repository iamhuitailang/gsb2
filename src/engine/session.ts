/**
 * 练习会话状态：学生答案、依赖标记、进度与“退回一步”。
 * 不依赖 DOM，纯逻辑可直接单元测试。
 */
import type { DivisionModel, DivisionStep } from './division';
import {
  checkStep,
  emptyEntry,
  findFirstError,
  type FirstError,
  type StepCheck,
  type StudentEntry,
} from './checker';

export interface ProblemInfo {
  dividendRaw: string;
  divisorRaw: string;
  /** 同步移位后的整数除法题面，如 "120 ÷ 30" */
  integerProblemText: string;
  sign: 1 | -1;
}

export interface SessionState {
  model: DivisionModel;
  problem: ProblemInfo;
  entries: Map<number, StudentEntry>;
  /** 依赖项被修改后需要重新核对的步（内容保留、醒目标记） */
  stale: Set<number>;
  /** 已揭示（已到达）的步数 */
  revealedCount: number;
  /** 除尽后允许续算添零的上限列（初始为最后一个原位数字列，停住模式） */
  appendLimit: number;
  /** 最近一次“定位误差”结果 */
  firstError: FirstError | null;
}

export function createSession(model: DivisionModel, problem: ProblemInfo): SessionState {
  return {
    model,
    problem,
    entries: new Map(),
    stale: new Set(),
    revealedCount: 1,
    appendLimit: model.aDigits.length - 1,
    firstError: null,
  };
}

export function getEntry(state: SessionState, index: number): StudentEntry {
  return state.entries.get(index) ?? emptyEntry();
}

export function getCheck(state: SessionState, step: DivisionStep): StepCheck {
  return checkStep(step, getEntry(state, step.index), state.stale.has(step.index), state.model.divisor);
}

export function canRevealNext(state: SessionState): boolean {
  if (state.revealedCount >= state.model.steps.length) return false;
  const next = state.model.steps[state.revealedCount];
  // 除尽后默认停住：添零列受 appendLimit 限制，学生点“继续添零”再放宽
  if (next.afterTermination && next.column > state.appendLimit) return false;
  return true;
}

export function revealNext(state: SessionState): SessionState {
  if (!canRevealNext(state)) return state;
  return { ...state, revealedCount: state.revealedCount + 1, firstError: null };
}

/** 除尽后允许继续添零，一次放宽 6 列（题面上这些 0 用“添的 0”样式） */
export function allowMoreZeros(state: SessionState, amount = 6): SessionState {
  return {
    ...state,
    appendLimit: Math.min(state.appendLimit + amount, state.model.steps.length - 1),
  };
}

/**
 * 退回一步：只回收进度，不清答案。再前进时已填内容原样出现，
 * 若退回后改写了较早一步，后续依赖项由 setEntry 标 stale。
 */
export function undo(state: SessionState): SessionState {
  if (state.revealedCount <= 1) return state;
  return { ...state, revealedCount: state.revealedCount - 1, firstError: null };
}

/**
 * 学生填写某步某字段。改写已有内容时，其后所有已作答步骤标 stale，
 * 被依赖的填项内容一律保留。
 */
export function setEntry(
  state: SessionState,
  index: number,
  patch: Partial<StudentEntry>,
): SessionState {
  const entries = new Map(state.entries);
  const current = entries.get(index) ?? emptyEntry();
  const nextEntry: StudentEntry = { ...current, ...patch };
  entries.set(index, nextEntry);

  const stale = new Set(state.stale);
  const hadContent =
    current.quotientDigit.trim() !== '' ||
    current.product.trim() !== '' ||
    current.remainder.trim() !== '';
  if (hadContent) {
    for (const [idx] of entries) {
      if (idx > index) stale.add(idx);
    }
  }
  // 本步改对则解除本步的 stale（上游仍可能使它再度失效，由下一次写入重新打标）
  const step = state.model.steps[index];
  const check = checkStep(step, nextEntry, stale.has(index), state.model.divisor);
  if (check.allCorrect) stale.delete(index);

  return { ...state, entries, stale, firstError: null };
}

/** 定位误差：返回首个出错步骤（未填不算错） */
export function locateError(state: SessionState): SessionState {
  return {
    ...state,
    firstError: findFirstError(
      state.model,
      state.entries,
      state.stale,
      state.revealedCount,
    ),
  };
}
