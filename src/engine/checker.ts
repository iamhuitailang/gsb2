/**
 * 学生作答核对：
 * - 来源数字（移下来的数字、用上的余数、原被除数数字）只展示、不可编辑，永远不会被抹掉；
 * - 学生每步填写 商位、乘积、减后余数 三项，逐项判定；
 * - 修改较早一步后，后续已填项标记为 stale（依赖项醒目标出），但内容保留；
 * - 提供“误差从哪步开始”的首个错误定位。
 */
import type { DivisionModel, DivisionStep } from './division';

export type FieldStatus = 'empty' | 'correct' | 'wrong' | 'invalid';

export interface StudentEntry {
  quotientDigit: string;
  product: string;
  remainder: string;
}

export interface FieldResult {
  status: FieldStatus;
  expected: string;
  message: string;
}

export interface StepCheck {
  quotient: FieldResult;
  product: FieldResult;
  remainder: FieldResult;
  /** 三项全对 */
  allCorrect: boolean;
  /** 至少填了一项（用于区分未作答与错误） */
  touched: boolean;
  /** 上游被修改、依赖链需要重新核对（内容不清除） */
  stale: boolean;
}

const INT_RE = /^\d+$/;

/** 只接受非负整数输入；返回 null 表示无法解析 */
function parseNonNegativeInt(s: string): bigint | null {
  const t = s.trim();
  if (!INT_RE.test(t)) return null;
  try {
    return BigInt(t);
  } catch {
    return null;
  }
}

function checkField(
  raw: string,
  expected: bigint,
  wrongMessage: string,
): FieldResult {
  const t = raw.trim();
  if (t === '') {
    return { status: 'empty', expected: String(expected), message: '还未填写' };
  }
  const value = parseNonNegativeInt(t);
  if (value === null) {
    return {
      status: 'invalid',
      expected: String(expected),
      message: '这里只能填非负整数（余数、乘积都不带小数点）',
    };
  }
  if (value === expected) {
    return { status: 'correct', expected: String(expected), message: '正确' };
  }
  return { status: 'wrong', expected: String(expected), message: wrongMessage };
}

/** 单步判定（stale 由会话状态外部注入） */
export function checkStep(
  step: DivisionStep,
  entry: StudentEntry,
  stale: boolean,
  divisor: bigint,
): StepCheck {
  const q = step.quotientDigit;
  const qPlusOne = q + 1;
  const qMessage =
    q < 9
      ? `应商 ${q}：${step.working} ÷ ${divisor}，最大能商 ${q}（${q}×${divisor}=${step.product} ≤ ${step.working}，而 ${qPlusOne}×${divisor}=${BigInt(qPlusOne) * divisor} 已超过）`
      : `应商 ${q}：${step.working} ÷ ${divisor}，最大只能商 9`;

  const quotient = checkField(entry.quotientDigit, BigInt(q), qMessage);
  const product = checkField(
    entry.product,
    step.product,
    `乘积应为 ${q} × ${divisor} = ${step.product}`,
  );
  const remainder = checkField(
    entry.remainder,
    step.remainderAfter,
    `余数应为 ${step.working} − ${step.product} = ${step.remainderAfter}`,
  );

  const touched =
    entry.quotientDigit.trim() !== '' ||
    entry.product.trim() !== '' ||
    entry.remainder.trim() !== '';
  const allCorrect =
    quotient.status === 'correct' &&
    product.status === 'correct' &&
    remainder.status === 'correct';

  return { quotient, product, remainder, allCorrect, touched, stale };
}

export interface FirstError {
  step: DivisionStep;
  check: StepCheck;
  /** 首个错误的字段名 */
  field: 'quotient' | 'product' | 'remainder';
}

/** 在已揭示的步骤中找第一个错误（未作答不算错） */
export function findFirstError(
  model: DivisionModel,
  entries: Map<number, StudentEntry>,
  staleSet: Set<number>,
  revealedCount: number,
): FirstError | null {
  for (const step of model.steps.slice(0, revealedCount)) {
    const entry = entries.get(step.index) ?? { quotientDigit: '', product: '', remainder: '' };
    const check = checkStep(step, entry, staleSet.has(step.index), model.divisor);
    if (!check.touched || check.allCorrect) continue;
    const field =
      check.quotient.status === 'wrong' || check.quotient.status === 'invalid'
        ? 'quotient'
        : check.product.status === 'wrong' || check.product.status === 'invalid'
          ? 'product'
          : 'remainder';
    return { step, check, field };
  }
  return null;
}

export function emptyEntry(): StudentEntry {
  return { quotientDigit: '', product: '', remainder: '' };
}
