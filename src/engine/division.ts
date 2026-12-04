/**
 * 整数竖式除法引擎（BigInt 精确运算）。
 *
 * 输入已由 decimal.ts 同步移动小数点化为整数 A ÷ B，本模块只处理非负整数，
 * 符号由外层贴回。每一步记录：移下来的数字及其来源（原数字 / 添的 0）、
 * 用上的余数、商位、乘积、减后余数，以及在竖式中的列位置（对齐信息）。
 */

export type DigitSource = 'original' | 'appended';

export interface DivisionStep {
  /** 从 0 开始的步序号 */
  index: number;
  /** 该步在竖式中占据的列（0 = 最左；A 有 n 位时，列 0..n-1 为原位，列 n 起为添零区） */
  column: number;
  /** 移下来的数字 0..9 */
  digit: number;
  /** 移下数字的来源：original=原题数字（含原有的 0），appended=除尽/续算时添的 0 */
  digitSource: DigitSource;
  /** source 为 original 时，在 A 数字串中的下标 */
  originalIndex: number | null;
  /** 本步开始时用上的余数（上一步减剩的） */
  remainderBefore: bigint;
  /** 余数 ×10 + 移下数字 */
  working: bigint;
  /** 商的当前位 0..9 */
  quotientDigit: number;
  /** 商位 × 除数 */
  product: bigint;
  /** 减完后的余数（即下一步的 remainderBefore） */
  remainderAfter: bigint;
  /** 该商位属于商的整数部分还是小数部分 */
  part: 'integer' | 'fraction';
  /** 整数部分的前导 0（纸面上通常不写，但保留位置以维持对齐） */
  leadingZero: boolean;
  /** 除尽（余数已为 0）之后继续添零产生的步 */
  afterTermination: boolean;
  /** 该步属于循环节（含第一轮） */
  inCycle: boolean;
  /** 该步是循环节第二轮及以后的重复 */
  cycleRepeat: boolean;
}

export interface CycleInfo {
  /** 循环节起始步序号 */
  startStep: number;
  /** 循环节长度（商的位数） */
  length: number;
  /** 循环节数字串 */
  digits: string;
  /** 面向学生的起始位描述 */
  startLabel: string;
}

export interface DivisionModel {
  /** 化为整数后的被除数数字串（保留前导零） */
  aDigits: string;
  /** 化为整数后的除数数字串 */
  bDigits: string;
  divisor: bigint;
  /** 商的符号（竖式按绝对值演算） */
  sign: 1 | -1;
  /** 小数点同步右移的位数 */
  shift: number;
  steps: DivisionStep[];
  /** 首次除尽的步序号；未除尽为 null */
  terminatedAtStep: number | null;
  cycle: CycleInfo | null;
  /** 商的小数点在第几步之后（A 有 n 位时 = n-1） */
  decimalPointAfterStep: number;
  /** 是否因步数上限截断 */
  capped: boolean;
}

/** 最多预演多少步（循环续算 / 除尽后补零都在此上限内） */
export const MAX_STEPS = 48;

export interface BuildInput {
  b: bigint;
  aDigits: string;
  bDigits: string;
  sign: 1 | -1;
  shift: number;
}

export function buildDivisionModel(input: BuildInput): DivisionModel {
  const { b, aDigits, bDigits, sign, shift } = input;
  const n = aDigits.length;
  const steps: DivisionStep[] = [];
  /**
   * 余数 -> 该余数首次作为“开场余数”出现的步号。
   * 每步开场先查表：已登记说明同一个余数第二次开场，循环从当前步开始；
   * 否则把当前步登记为它的首次出现。余数 0 代表除尽，不入表。
   *
   * 只有原题数字全部移完、进入纯添零阶段（k >= n）后，“余数重复”才等价于循环：
   * 原题数字阶段即使余数相同，移下的数字不同（原题数字 vs 添的 0），商位并不重复。
   */
  const seen = new Map<bigint, number>();

  let rem = 0n;
  let terminatedAtStep: number | null = null;
  let cycle: CycleInfo | null = null;
  let nonzeroQuotientSeen = false;
  /** 是否已结束（除尽或循环确认）；结束后再产生的步仅用于“继续”演示 */
  let ended = false;

  for (let k = 0; k < MAX_STEPS; k++) {
    if (!ended && k >= n && rem !== 0n) {
      const firstSeenAt = seen.get(rem);
      if (firstSeenAt === undefined) {
        seen.set(rem, k);
      } else {
        // 添零阶段同一余数第二次开场：首次出现处即循环节起点。
        // 循环节各位此刻尚未算全，digits 与各步标记在全部步骤生成后回填。
        cycle = {
          startStep: firstSeenAt,
          length: k - firstSeenAt,
          digits: '',
          startLabel: quotientPositionLabel(firstSeenAt, n),
        };
        ended = true;
      }
    }

    const isOriginal = k < n;
    const digit = isOriginal ? Number(aDigits[k]) : 0;
    const working = rem * 10n + BigInt(digit);
    const quotientDigit = Number(working / b);
    const product = BigInt(quotientDigit) * b;
    const remainderAfter = working - product;
    const part: 'integer' | 'fraction' = k < n ? 'integer' : 'fraction';
    const leadingZero = part === 'integer' && !nonzeroQuotientSeen && quotientDigit === 0;
    if (quotientDigit !== 0) nonzeroQuotientSeen = true;

    // 循环区间按步号判定：startStep..startStep+len-1 为第一轮，之后为重复轮。
    // 注意循环可能在本步开场才确认，因此区间判断不能依赖“确认发生在何时”。
    const inCycle = cycle !== null && k >= cycle.startStep;
    const cycleRepeat =
      cycle !== null && k >= cycle.startStep + cycle.length;

    steps.push({
      index: k,
      column: k,
      digit,
      digitSource: isOriginal ? 'original' : 'appended',
      originalIndex: isOriginal ? k : null,
      remainderBefore: rem,
      working,
      quotientDigit,
      product,
      remainderAfter,
      part,
      leadingZero,
      afterTermination: terminatedAtStep !== null,
      inCycle,
      cycleRepeat,
    });

    if (remainderAfter === 0n && terminatedAtStep === null) {
      terminatedAtStep = k;
      ended = true;
    }

    rem = remainderAfter;
  }

  // 循环可能在演算中段才确认，而此前属于循环第一轮的步已经入列；
  // 这里按最终区间统一回填循环节数字与各步 inCycle / cycleRepeat 标记。
  if (cycle) {
    cycle.digits = steps
      .slice(cycle.startStep, cycle.startStep + cycle.length)
      .map((s) => String(s.quotientDigit))
      .join('');
    for (const s of steps) {
      if (s.index >= cycle.startStep) {
        s.inCycle = true;
        s.cycleRepeat = s.index >= cycle.startStep + cycle.length;
      }
    }
  }

  return {
    aDigits,
    bDigits,
    divisor: b,
    sign,
    shift,
    steps,
    terminatedAtStep,
    cycle,
    decimalPointAfterStep: n - 1,
    capped: !ended,
  };
}

/** 商位的人类可读位置：j 为步序号，n 为被除数整数化后的位数 */
export function quotientPositionLabel(j: number, n: number): string {
  if (j < n) {
    return `商的整数部分第 ${n - j} 位（个位为第 1 位，向左数）`;
  }
  return `商的小数点后第 ${j - n + 1} 位`;
}

export interface QuotientView {
  /** 整数部分数字（已去掉前导零，全零则为 "0"），不含符号 */
  integer: string;
  /** 小数部分各位；带循环/补零标记 */
  fraction: FractionDigit[];
  hasFraction: boolean;
  text: string;
  signedText: string;
}

export interface FractionDigit {
  digit: number;
  stepIndex: number;
  inCycle: boolean;
  cycleRepeat: boolean;
  afterTermination: boolean;
  appendedSource: boolean;
}

/**
 * 取到第 revealStep 步（含）为止的商。用于随练习进度逐步展示。
 * 循环节无论从整数部分还是小数部分开始，统一用括号标出第一个完整循环节，
 * 例如 10÷3 -> 3.(3)、22÷7 -> 3.(142857)、1÷28 -> 0.03(571428)。
 */
export function formatQuotient(model: DivisionModel, revealStep?: number): QuotientView {
  const upto = revealStep ?? model.steps.length - 1;
  const shown = model.steps.filter((s) => s.index <= upto);
  const n = model.aDigits.length;

  const intSteps = shown.filter((s) => s.part === 'integer');
  const intDigits = intSteps.map((s) => s.quotientDigit);
  const firstNonzero = intDigits.findIndex((d) => d !== 0);
  const integer = firstNonzero === -1 ? '0' : intDigits.slice(firstNonzero).join('');

  const fraction: FractionDigit[] = shown
    .filter((s) => s.part === 'fraction')
    .map((s) => ({
      digit: s.quotientDigit,
      stepIndex: s.index,
      inCycle: s.inCycle,
      cycleRepeat: s.cycleRepeat,
      afterTermination: s.afterTermination,
      appendedSource: s.digitSource === 'appended',
    }));

  const hasFraction = fraction.length > 0;
  const cyc = model.cycle;
  // 循环节是否已在当前揭示范围内完整出现（起点 + 长度都已算出来）
  const cycleReady = cyc !== null && cyc.startStep + cyc.length <= upto + 1;

  const allDigits = shown.map((s) => s.quotientDigit);
  const renderSteps = (from: number, to: number): string =>
    allDigits.slice(from, to).map(String).join('');

  let intText = integer;
  let fracText = fraction.map((d) => String(d.digit)).join('');

  if (cycleReady && cyc) {
    if (cyc.startStep >= n) {
      // 循环完全在小数部分，如 0.03(571428)
      const pos = cyc.startStep - n;
      fracText = `${rawFracOf(fraction, 0, pos)}(${rawFracOf(fraction, pos, pos + cyc.length)})${rawFracOf(fraction, pos + cyc.length)}`;
    } else if (cyc.startStep + cyc.length <= n) {
      // 循环节完全落在整数部分，如 10÷3 -> 3.(3)
      const lead = renderSteps(0, cyc.startStep).replace(/^0+/, '');
      intText = `${lead === '' ? '0' : lead}(${renderSteps(cyc.startStep, cyc.startStep + cyc.length)})`;
    } else {
      // 括号跨过小数点：整数循环位开括号、小数部分闭合，如 (99.9…) 类
      const lead = renderSteps(0, cyc.startStep).replace(/^0+/, '');
      const intCycle = renderSteps(cyc.startStep, n);
      const fracCycleLen = cyc.startStep + cyc.length - n;
      intText = `${lead === '' ? '0' : lead}(${intCycle}`;
      fracText = `${rawFracOf(fraction, 0, fracCycleLen)})${rawFracOf(fraction, fracCycleLen)}`;
    }
  }

  const text = hasFraction ? `${intText}.${fracText}` : intText;
  const signPrefix = model.sign === -1 ? '-' : '';
  return { integer, fraction, hasFraction, text, signedText: signPrefix + text };
}

/** 取小数部分下标区间 [from, to) 的数字串；to 省略则取到末尾 */
function rawFracOf(fraction: FractionDigit[], from: number, to?: number): string {
  return fraction
    .slice(from, to)
    .map((d) => String(d.digit))
    .join('');
}
