/**
 * 精确小数：全程基于字符串与 BigInt，不经过 number，杜绝 0.1+0.2 一类的浮点误差。
 *
 * 一个 ParsedDecimal 记录：
 * - sign    符号（-1 / 1），0 永远取 +1
 * - digits  去掉小数点后的数字串（保留前导零与尾零，例如 "001.20" -> "00120"）
 * - scale   小数点后的位数（"001.20" -> 2）
 * - raw     学生输入的原始字符串（界面回显用，尾零原样保留）
 */

export interface ParsedDecimal {
  sign: 1 | -1;
  digits: string;
  scale: number;
  raw: string;
}

/** 界面上直接展示的位数限制（与下方校验保持一致） */
export const LIMITS = {
  /** 整数部分最多位数 */
  maxIntegerDigits: 10,
  /** 小数部分最多位数 */
  maxFractionDigits: 8,
  /** 去小数点后数字串的总长度上限 */
  maxTotalDigits: 12,
} as const;

const DECIMAL_RE = /^-?(?:\d+(?:\.\d*)?|\.\d+)$/;

/**
 * 解析并校验输入。错误信息面向学生，直接可以弹在界面上。
 */
export function parseDecimal(input: string, fieldName: string): ParsedDecimal {
  const raw = input.trim();
  if (raw === '' || raw === '-' || raw === '.') {
    throw new Error(`请填写${fieldName}`);
  }
  if (!DECIMAL_RE.test(raw)) {
    throw new Error(`${fieldName}只能由数字、小数点和开头的负号组成，且最多一个小数点`);
  }

  const sign: 1 | -1 = raw.startsWith('-') ? -1 : 1;
  const unsigned = sign === -1 ? raw.slice(1) : raw;
  const dotIndex = unsigned.indexOf('.');
  const intPart = dotIndex >= 0 ? unsigned.slice(0, dotIndex) : unsigned;
  const fracPart = dotIndex >= 0 ? unsigned.slice(dotIndex + 1) : '';

  if (intPart.length > LIMITS.maxIntegerDigits) {
    throw new Error(`${fieldName}整数部分不能超过 ${LIMITS.maxIntegerDigits} 位`);
  }
  if (fracPart.length > LIMITS.maxFractionDigits) {
    throw new Error(`${fieldName}小数部分不能超过 ${LIMITS.maxFractionDigits} 位`);
  }

  const digits = intPart + fracPart;
  if (digits.length > LIMITS.maxTotalDigits) {
    throw new Error(`${fieldName}去掉小数点后总位数不能超过 ${LIMITS.maxTotalDigits} 位`);
  }

  const isZero = digits.split('').every((c) => c === '0');
  return {
    sign: isZero ? 1 : sign,
    digits,
    scale: fracPart.length,
    raw,
  };
}

/** 数字串（可能含前导零）转 BigInt */
export function toBigInt(digits: string): bigint {
  return BigInt(digits);
}

/** 去掉前导零用于“整数除法”题面展示；全零串返回 "0"。原始数字串仍单独保留。 */
export function trimLeadingZeros(digits: string): string {
  const trimmed = digits.replace(/^0+/, '');
  return trimmed === '' ? '0' : trimmed;
}

/**
 * 把两个小数化为整数比 a / b（同步移动小数点，乘同一个 10 的幂）。
 * 返回 a、b 以及各自的原始小数信息，供界面展示“转化为整数除法”的过程。
 */
export function toIntegerRatio(dividend: ParsedDecimal, divisor: ParsedDecimal) {
  if (toBigInt(divisor.digits) === 0n) {
    throw new Error('除数不能为 0');
  }
  const shift = Math.max(dividend.scale, divisor.scale);
  const padA = shift - dividend.scale;
  const padB = shift - divisor.scale;
  const aDigits = dividend.digits + '0'.repeat(padA);
  const bDigits = divisor.digits + '0'.repeat(padB);
  return {
    a: toBigInt(aDigits),
    b: toBigInt(bDigits),
    aDigits,
    bDigits,
    shift,
    /** 转化后被除数的小数位数（a 本身是整数，故商的小数点距右侧 shift 位） */
    quotientFractionDigits: shift,
  };
}
