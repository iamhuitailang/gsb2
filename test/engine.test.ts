import { describe, expect, it } from 'vitest';
import {
  buildProblem,
  createPractice,
  formatQuotient,
  LIMITS,
  parseDecimal,
  revealNext,
  setEntry,
  undo,
  allowMoreZeros,
  canRevealNext,
  locateError,
  getCheck,
  getEntry,
  emptyEntry,
  MAX_STEPS,
} from '../src/engine';

/** 把每步商位拼成字符串，便于断言 */
function quotientDigits(model: ReturnType<typeof buildProblem>['model']) {
  return model.steps.map((s) => s.quotientDigit).join('');
}

describe('精确解析：保留原题尾零，不经过浮点', () => {
  it('1.20 的尾零与两位小数被原样保留', () => {
    const d = parseDecimal('1.20', '被除数');
    expect(d.digits).toBe('120');
    expect(d.scale).toBe(2);
    expect(d.raw).toBe('1.20');
  });

  it('0.30 保留尾零；-0.00 归一为正号零', () => {
    const d = parseDecimal('0.30', '除数');
    expect(d.digits).toBe('030');
    expect(d.scale).toBe(2);
    const zero = parseDecimal('-0.00', 'x');
    expect(zero.sign).toBe(1);
  });

  it('整数、带前导零、纯小数都能解析', () => {
    expect(parseDecimal('28', 'x').digits).toBe('28');
    expect(parseDecimal('007.5', 'x').digits).toBe('0075');
    expect(parseDecimal('.5', 'x').digits).toBe('5');
    expect(parseDecimal('-3.14', 'x').sign).toBe(-1);
  });

  it('位数限制按界面声明生效', () => {
    expect(() => parseDecimal('1' + '0'.repeat(LIMITS.maxIntegerDigits), 'x')).toThrow(
      /整数部分不能超过/,
    );
    expect(() => parseDecimal('0.' + '1'.repeat(LIMITS.maxFractionDigits + 1), 'x')).toThrow(
      /小数部分不能超过/,
    );
    expect(() => parseDecimal('abc', 'x')).toThrow();
    expect(() => parseDecimal('1.2.3', 'x')).toThrow();
    expect(() => parseDecimal('', 'x')).toThrow('请填写');
  });
});

describe('1 ÷ 28：循环前各位、循环起点与来源标记', () => {
  const { model, problem } = buildProblem({ dividend: '1', divisor: '28' });

  it('整数化后为 1 ÷ 28，第一步商 0、余数 1', () => {
    expect(problem.integerProblemText).toBe('1 ÷ 28');
    expect(model.steps[0]).toMatchObject({
      digit: 1,
      digitSource: 'original',
      quotientDigit: 0,
      remainderAfter: 1n,
      part: 'integer',
      leadingZero: true,
    });
  });

  it('逐位商为 003571428571428…（首位是整数部分前导 0）', () => {
    expect(quotientDigits(model).startsWith('003571428571428')).toBe(true);
  });

  it('从商的小数点后第 3 位开始循环，循环节 571428', () => {
    expect(model.cycle).not.toBeNull();
    // 第一步是整数位（k=0），小数后第 3 位对应 k=3
    expect(model.cycle!.startStep).toBe(3);
    expect(model.cycle!.length).toBe(6);
    expect(model.cycle!.digits).toBe('571428');
    expect(model.cycle!.startLabel).toContain('小数点后第 3 位');
  });

  it('循环节第二轮被标为重复，第一轮不标', () => {
    const first = model.steps[3];
    const second = model.steps[9];
    expect(first.inCycle).toBe(true);
    expect(first.cycleRepeat).toBe(false);
    // 第一轮最后一位（k=8）也不是重复
    expect(model.steps[8].cycleRepeat).toBe(false);
    expect(second.inCycle).toBe(true);
    expect(second.cycleRepeat).toBe(true);
  });

  it('原题只有 1 位，其余移下的 0 全部标为“添的 0”', () => {
    expect(model.steps[0].digitSource).toBe('original');
    expect(model.steps.slice(1).every((s) => s.digitSource === 'appended')).toBe(true);
  });

  it('商的展示给第一个循环节加括号：0.03(571428)', () => {
    // 揭示到 k=8（整数位 + 8 个小数位），循环节已完整出现一轮
    expect(formatQuotient(model, 8).signedText).toBe('0.03(571428)');
    // 完整视图：括号只包第一个循环节，括号外是随后逐位算出的重复数字
    const cyc = model.cycle!;
    const outside = model.steps
      .filter((s) => s.part === 'fraction')
      .slice(cyc.startStep - model.aDigits.length + cyc.length)
      .map((s) => s.quotientDigit)
      .join('');
    expect(formatQuotient(model).signedText).toBe(`0.03(571428)${outside}`);
    expect(outside.startsWith('571428')).toBe(true);
  });
});

describe('1.20 ÷ 0.30：尾零保留、除尽、停住/补零两种表现', () => {
  const { model, problem } = buildProblem({ dividend: '1.20', divisor: '0.30' });

  it('原题字符串原样回显，移位后为 120 ÷ 30', () => {
    expect(problem.dividendRaw).toBe('1.20');
    expect(problem.divisorRaw).toBe('0.30');
    expect(problem.integerProblemText).toBe('120 ÷ 30');
    expect(model.aDigits).toBe('120');
    expect(model.bDigits).toBe('030');
  });

  it('前三步移下的数字 1、2、0 都来自原题（尾零未被抹掉）', () => {
    expect(model.steps.slice(0, 3).map((s) => [s.digit, s.digitSource])).toEqual([
      [1, 'original'],
      [2, 'original'],
      [0, 'original'],
    ]);
  });

  it('商为 4，第三步除尽', () => {
    expect(model.steps.map((s) => s.quotientDigit).slice(0, 3)).toEqual([0, 0, 4]);
    expect(model.terminatedAtStep).toBe(2);
    expect(model.cycle).toBeNull();
    expect(formatQuotient(model, 2).signedText).toBe('4');
  });

  it('除尽后默认停住：第四步（添零）不可进入，点继续后才可进入', () => {
    let state = createPractice({ dividend: '1.20', divisor: '0.30' });
    state.revealedCount = 3;
    expect(canRevealNext(state)).toBe(false);
    state = allowMoreZeros(state);
    expect(canRevealNext(state)).toBe(true);
    state = revealNext(state);
    const step = model.steps[3];
    expect(step.afterTermination).toBe(true);
    expect(step.digitSource).toBe('appended');
    expect(step.quotientDigit).toBe(0);
  });
});

describe('负数与其他精确结果', () => {
  it('异号得负，竖式按绝对值演算', () => {
    const { model } = buildProblem({ dividend: '-1', divisor: '28' });
    expect(model.sign).toBe(-1);
    expect(formatQuotient(model).signedText.startsWith('-')).toBe(true);
    const both = buildProblem({ dividend: '-1', divisor: '-28' });
    expect(both.model.sign).toBe(1);
  });

  it('1 ÷ 3 = 0.(3)，循环从小数后第 1 位开始', () => {
    const { model } = buildProblem({ dividend: '1', divisor: '3' });
    expect(model.cycle!.startStep).toBe(1);
    expect(model.cycle!.digits).toBe('3');
    expect(formatQuotient(model).signedText.startsWith('0.(3)33')).toBe(true);
  });

  it('10 ÷ 3：添零阶段检测到循环节 3，商写作 3.(3)', () => {
    const { model } = buildProblem({ dividend: '10', divisor: '3' });
    // n=2，添零阶段从 k=2 开始；余数 1 在个位(k=1)与添零首位(k=2)开场相同
    expect(model.cycle!.digits).toBe('3');
    expect(model.cycle!.length).toBe(1);
    expect(model.cycle!.startStep).toBe(2);
    expect(model.steps[1].quotientDigit).toBe(3);
    const view = formatQuotient(model);
    expect(view.signedText.startsWith('3.(3)333')).toBe(true);
  });

  it('22 ÷ 7 = 3.(142857)，循环从第一位小数 k=2 开始', () => {
    const { model } = buildProblem({ dividend: '22', divisor: '7' });
    expect(model.steps[1].quotientDigit).toBe(3);
    expect(model.cycle!.startStep).toBe(2);
    expect(model.cycle!.length).toBe(6);
    expect(model.cycle!.digits).toBe('142857');
    expect(formatQuotient(model).signedText.startsWith('3.(142857)142857')).toBe(true);
  });

  it('0.1 + 类数值精确：1 ÷ 8 = 0.125 且除尽', () => {
    const { model } = buildProblem({ dividend: '1', divisor: '8' });
    expect(model.terminatedAtStep).toBe(3);
    expect(quotientDigits(model).startsWith('0125')).toBe(true);
  });

  it('整除：6 ÷ 2 在原位数字内除尽，没有添零步被当作原题数字', () => {
    const { model } = buildProblem({ dividend: '6', divisor: '2' });
    expect(model.terminatedAtStep).toBe(0);
    expect(model.steps[0].digitSource).toBe('original');
    expect(model.steps[1].afterTermination).toBe(true);
  });

  it('除零被拒绝', () => {
    expect(() => buildProblem({ dividend: '1', divisor: '0' })).toThrow('除数不能为 0');
  });
});

describe('逐步核对与作答状态', () => {
  it('每步可查商位、移下数字、余数与对齐列', () => {
    const { model } = buildProblem({ dividend: '1', divisor: '28' });
    const s1 = model.steps[1]; // 小数后第 1 位：rem 1，添 0 得 10，商 0 余 10
    expect(s1).toMatchObject({
      column: 1,
      digit: 0,
      digitSource: 'appended',
      remainderBefore: 1n,
      working: 10n,
      quotientDigit: 0,
      product: 0n,
      remainderAfter: 10n,
    });
    const s2 = model.steps[2]; // 小数后第 2 位：再添 0 得 100，商 3，84，余 16
    expect(s2).toMatchObject({
      column: 2,
      digit: 0,
      digitSource: 'appended',
      remainderBefore: 10n,
      working: 100n,
      quotientDigit: 3,
      product: 84n,
      remainderAfter: 16n,
    });
  });

  it('正确作答判定通过，错误给出带正确值的提示', () => {
    const { model } = buildProblem({ dividend: '1', divisor: '28' });
    const step = model.steps[0];
    const ok = getCheck(
      { model, entries: new Map([[0, { quotientDigit: '0', product: '0', remainder: '1' }]]), stale: new Set(), revealedCount: 1, appendLimit: 0, firstError: null, problem: { dividendRaw: '1', divisorRaw: '28', integerProblemText: '1 ÷ 28', sign: 1 } },
      step,
    );
    expect(ok.allCorrect).toBe(true);

    const bad = getCheck(
      { model, entries: new Map([[0, { quotientDigit: '1', product: '28', remainder: '0' }]]), stale: new Set(), revealedCount: 1, appendLimit: 0, firstError: null, problem: { dividendRaw: '1', divisorRaw: '28', integerProblemText: '1 ÷ 28', sign: 1 } },
      step,
    );
    expect(bad.quotient.status).toBe('wrong');
    expect(bad.quotient.expected).toBe('0');
    expect(bad.quotient.message).toContain('最大能商 0');
  });

  it('修正较早一步后，后续依赖项醒目标 stale 且内容保留', () => {
    let state = createPractice({ dividend: '22', divisor: '7' });
    // 依次答对前三步
    for (let i = 0; i < 3; i++) {
      const s = state.model.steps[i];
      state = setEntry(state, i, {
        quotientDigit: String(s.quotientDigit),
        product: String(s.product),
        remainder: String(s.remainderAfter),
      });
      state = revealNext(state);
    }
    expect(state.stale.size).toBe(0);
    // 改写第 0 步
    state = setEntry(state, 0, { quotientDigit: '9' });
    expect(state.stale.has(1)).toBe(true);
    expect(state.stale.has(2)).toBe(true);
    // 被依赖的填项没有被抹掉
    expect(getEntry(state, 1).quotientDigit).not.toBe('');
    expect(getEntry(state, 2).quotientDigit).not.toBe('');
  });

  it('误差定位返回第一个出错的步骤与字段', () => {
    let state = createPractice({ dividend: '1', divisor: '8' });
    const s0 = state.model.steps[0];
    state = setEntry(state, 0, {
      quotientDigit: String(s0.quotientDigit),
      product: String(s0.product),
      remainder: '9', // 应为 1
    });
    state = locateError(state);
    expect(state.firstError!.step.index).toBe(0);
    expect(state.firstError!.field).toBe('remainder');
  });

  it('退回一步不清答案；再前进按同样结果继续', () => {
    let state = createPractice({ dividend: '1', divisor: '8' });
    const s0 = state.model.steps[0];
    state = setEntry(state, 0, {
      quotientDigit: String(s0.quotientDigit),
      product: String(s0.product),
      remainder: String(s0.remainderAfter),
    });
    state = revealNext(state);
    expect(state.revealedCount).toBe(2);
    state = undo(state);
    expect(state.revealedCount).toBe(1);
    expect(getEntry(state, 0).remainder).toBe(String(s0.remainderAfter));
    state = revealNext(state);
    expect(state.revealedCount).toBe(2);
    // 模型结果不变
    expect(state.model.steps[1].quotientDigit).toBe(1);
  });

  it('非法输入与空输入区分对待', () => {
    const { model } = buildProblem({ dividend: '1', divisor: '8' });
    const check = getCheck(
      {
        model,
        entries: new Map([[0, { quotientDigit: '1.5', product: '', remainder: '' }]]),
        stale: new Set(),
        revealedCount: 1,
        appendLimit: 0,
        firstError: null,
        problem: { dividendRaw: '1', divisorRaw: '8', integerProblemText: '1 ÷ 8', sign: 1 },
      },
      model.steps[0],
    );
    expect(check.quotient.status).toBe('invalid');
    expect(check.product.status).toBe('empty');
    expect(emptyEntry()).toEqual({ quotientDigit: '', product: '', remainder: '' });
  });
});

describe('步数上限与无浮点保证', () => {
  it('模型步数不超过 MAX_STEPS', () => {
    const { model } = buildProblem({ dividend: '1', divisor: '28' });
    expect(model.steps.length).toBe(MAX_STEPS);
  });

  it('1.1 类输入全程字符串处理，结果按位稳定（不受 0.1 浮点影响）', () => {
    const { model, problem } = buildProblem({ dividend: '1.1', divisor: '0.3' });
    // 1.1 / 0.3 = 11/3 = 3.666…；11 有两位，k=0 是十位前导 0，个位商 3 在 k=1
    expect(problem.integerProblemText).toBe('11 ÷ 3');
    expect(model.cycle!.digits).toBe('6');
    expect(model.steps[0].quotientDigit).toBe(0);
    expect(model.steps[1].quotientDigit).toBe(3);
    expect(model.steps.slice(3).every((s) => s.quotientDigit === 6)).toBe(true);
  });
});
