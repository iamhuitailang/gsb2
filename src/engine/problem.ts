/**
 * 题目装配：原始字符串输入 -> 精确解析 -> 同步移动小数点 -> 竖式模型 + 会话信息。
 * 全程 BigInt，浏览器小数误差没有机会进入答案。
 */
import { parseDecimal, toIntegerRatio, trimLeadingZeros } from './decimal';
import { buildDivisionModel, type DivisionModel } from './division';
import { createSession, type ProblemInfo, type SessionState } from './session';

export interface RawProblem {
  dividend: string;
  divisor: string;
}

export function buildProblem(raw: RawProblem): { model: DivisionModel; problem: ProblemInfo } {
  const dividend = parseDecimal(raw.dividend, '被除数');
  const divisor = parseDecimal(raw.divisor, '除数');
  const ratio = toIntegerRatio(dividend, divisor);
  const sign: 1 | -1 = dividend.sign * divisor.sign === -1 ? -1 : 1;

  const model = buildDivisionModel({
    b: ratio.b,
    aDigits: ratio.aDigits,
    bDigits: ratio.bDigits,
    sign,
    shift: ratio.shift,
  });

  const problem: ProblemInfo = {
    dividendRaw: dividend.raw,
    divisorRaw: divisor.raw,
    // 题面去掉整数的前导零（如 030 -> 30）；竖式里原始数字串仍带前导零保留
    integerProblemText: `${trimLeadingZeros(ratio.aDigits)} ÷ ${trimLeadingZeros(ratio.bDigits)}`,
    sign,
  };
  return { model, problem };
}

export function createPractice(raw: RawProblem): SessionState {
  const { model, problem } = buildProblem(raw);
  return createSession(model, problem);
}
