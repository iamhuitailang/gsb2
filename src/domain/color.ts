import type { Pigment, RGB, Recipe, RecipeCandidate } from './types';

export function rgbCss(c: RGB, digits = 0): string {
  const clamp = (v: number) => Math.min(255, Math.max(0, v));
  const fmt = (v: number) => (digits ? v.toFixed(digits) : String(Math.round(clamp(v))));
  return `rgb(${fmt(clamp(c.r))}, ${fmt(clamp(c.g))}, ${fmt(clamp(c.b))})`;
}

/**
 * 加权平均混色模型：
 *   混合色 = Σ(剂量_i × 颜料色_i) / Σ剂量_i
 *
 * 关键性质：把同样的总用量拆成几个小剂量（等比缩放各颜料剂量），
 * 分子分母同比例变化，结果完全一致 —— 等色异配的数学基础。
 */
export function mixColor(pigments: Pigment[], recipe: Recipe): RGB {
  let weight = 0;
  let r = 0;
  let g = 0;
  let b = 0;
  for (const p of pigments) {
    const dose = recipe[p.id] ?? 0;
    if (dose <= 0) continue;
    weight += dose;
    r += dose * p.color.r;
    g += dose * p.color.g;
    b += dose * p.color.b;
  }
  if (weight === 0) {
    // 空配方没有颜色，约定为黑，调用方应先过滤
    return { r: 0, g: 0, b: 0 };
  }
  return { r: r / weight, g: g / weight, b: b / weight };
}

export function channelDelta(actual: RGB, target: RGB): RGB {
  return { r: actual.r - target.r, g: actual.g - target.g, b: actual.b - target.b };
}

/** 三通道欧氏距离（容差判定口径） */
export function colorDistance(a: RGB, b: RGB): number {
  const dr = a.r - b.r;
  const dg = a.g - b.g;
  const db = a.b - b.b;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

/** 总剂量 */
export function totalDose(recipe: Recipe): number {
  return Object.values(recipe).reduce((s, d) => s + d, 0);
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

/**
 * 归一化配比签名：把各剂量除以它们的最大公约数。
 * [1,1,0] 与 [2,2,0]、[3,3,0] 签名相同，归为同一配比类别。
 */
export function ratioSignature(recipe: Recipe, pigmentIds: string[]): string {
  const doses = pigmentIds.map((id) => recipe[id] ?? 0);
  const g = doses.reduce((acc, d) => gcd(acc, d), 0);
  if (g === 0) return pigmentIds.map(() => 0).join(':');
  return doses.map((d) => d / g).join(':');
}

/** 评估一份配方相对目标的完整结果 */
export function evaluateRecipe(
  pigments: Pigment[],
  recipe: Recipe,
  target: RGB,
): RecipeCandidate {
  const mixed = mixColor(pigments, recipe);
  const delta = channelDelta(mixed, target);
  const shortfalls: RecipeCandidate['shortfalls'] = {};
  for (const p of pigments) {
    const needed = recipe[p.id] ?? 0;
    // 锁定的颜料本次完全不可用，等价可用量为 0
    const available = p.locked ? 0 : p.stock;
    if (needed > available) {
      shortfalls[p.id] = { needed, available };
    }
  }
  return {
    recipe,
    mixed,
    channelDelta: delta,
    distance: colorDistance(mixed, target),
    totalDose: totalDose(recipe),
    feasible: Object.keys(shortfalls).length === 0,
    shortfalls,
    ratioKey: ratioSignature(recipe, pigments.map((p) => p.id)),
  };
}

/** 枚举某只调色盘上所有满足离散档与固定用量约束的非空配方 */
export function enumerateRecipes(pigments: Pigment[]): Recipe[] {
  const ids: string[] = [];
  const options: number[][] = [];
  for (const p of pigments) {
    ids.push(p.id);
    if (p.fixedDose !== null) {
      // 固定用量：只允许这一档
      options.push([p.fixedDose]);
    } else if (p.locked) {
      // 锁定：只能取 0
      options.push([0]);
    } else {
      const levels: number[] = [];
      for (let d = 0; d <= p.maxDose; d++) levels.push(d);
      options.push(levels);
    }
  }

  const results: Recipe[] = [];
  const current: number[] = new Array(ids.length).fill(0);

  const walk = (index: number) => {
    if (index === ids.length) {
      const recipe: Recipe = {};
      let sum = 0;
      ids.forEach((id, i) => {
        recipe[id] = current[i];
        sum += current[i];
      });
      if (sum > 0) results.push(recipe);
      return;
    }
    for (const level of options[index]) {
      current[index] = level;
      walk(index + 1);
    }
  };

  walk(0);
  return results;
}
