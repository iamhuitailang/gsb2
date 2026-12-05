/**
 * 可播种的确定性 PRNG（mulberry32）。
 * 同一 seed 永远生成同一条录音，练习页刷新后结果可复现、可测试。
 */
export class Rng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  /** [0, 1) 均匀分布 */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** 均值 0、标准差 sigma 的高斯样本（Box–Muller） */
  gaussian(sigma = 1): number {
    const u = Math.max(this.next(), 1e-12);
    const v = this.next();
    return sigma * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  /** [min, max) 均匀分布 */
  uniform(min: number, max: number): number {
    return min + this.next() * (max - min);
  }
}

/** 一阶泄漏积分器，用于把白噪声整成棕色噪声（低频底声） */
export function onePoleLowpass(previous: number, input: number, coeff: number): number {
  return previous + coeff * (input - previous);
}
