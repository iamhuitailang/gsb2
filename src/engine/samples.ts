/**
 * 内置样例。保留原始书写：1.20 与 0.30 的尾零不会被抹掉，
 * 界面回显与“移动小数点”过程都基于原始字符串。
 */
import type { RawProblem } from './problem';

export interface SampleProblem extends RawProblem {
  id: string;
  title: string;
  hint: string;
}

export const SAMPLES: SampleProblem[] = [
  {
    id: 'one-over-28',
    title: '1 ÷ 28（循环小数）',
    dividend: '1',
    divisor: '28',
    hint: '商 0.03571428…，从商的小数点后第 3 位开始进入循环，循环节 571428；先核对循环前的 0、3、5 三位。',
  },
  {
    id: 'decimal-trailing-zero',
    title: '1.20 ÷ 0.30（原题尾零）',
    dividend: '1.20',
    divisor: '0.30',
    hint: '原题里的两个尾零照常显示；同步移动两位小数点化为 120 ÷ 30，除尽后可选择停住或继续添零对照。',
  },
];
