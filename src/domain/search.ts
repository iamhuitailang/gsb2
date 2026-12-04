import { enumerateRecipes, evaluateRecipe } from './color';
import type { Palette, RecipeCandidate, TargetResult } from './types';

/**
 * 针对一个目标颜色，枚举所有离散配方并按容差过滤。
 *
 * 注意：本函数是纯派生 —— 每次都依据传入的最新颜料状态（库存/锁定/固定档）
 * 重新枚举，UI 不保存候选列表，因此锁定或改库存后选择框里不会残留旧候选。
 */
export function searchTarget(palette: Palette, tolerance: number): TargetResult {
  const allRecipes = enumerateRecipes(palette.pigments);
  const candidates: RecipeCandidate[] = [];
  const ratioKeys = new Set<string>();

  for (const recipe of allRecipes) {
    const candidate = evaluateRecipe(palette.pigments, recipe, palette.targets[0]?.color ?? { r: 0, g: 0, b: 0 });
    if (candidate.distance <= tolerance) {
      candidates.push(candidate);
      ratioKeys.add(candidate.ratioKey);
    }
  }

  candidates.sort((a, b) => {
    // 可配成的排前面，同类内按色差、再按总剂量
    if (a.feasible !== b.feasible) return a.feasible ? -1 : 1;
    if (a.distance !== b.distance) return a.distance - b.distance;
    return a.totalDose - b.totalDose;
  });

  return {
    target: palette.targets[0],
    candidates,
    distinctRatioCount: ratioKeys.size,
    hasFeasible: candidates.some((c) => c.feasible),
  };
}

/** 对一只调色盘的全部目标分别搜索 */
export function searchAllTargets(palette: Palette, tolerance: number): TargetResult[] {
  return palette.targets.map((target) =>
    searchTarget({ ...palette, targets: [target] }, tolerance),
  );
}

/** 配方稳定身份（不随库存/锁定变化，只看剂量组合），用于"新增候选"高亮 */
export function recipeIdentity(candidate: RecipeCandidate): string {
  return candidate.ratioKey + '#' + candidate.totalDose;
}

/** 找出相对上一次结果新增的候选身份集合 */
export function diffNewCandidates(
  prev: TargetResult[] | null,
  next: TargetResult[],
): Set<string> {
  const prevIdsByTarget = new Map<string, Set<string>>();
  if (prev) {
    for (const r of prev) {
      prevIdsByTarget.set(r.target.id, new Set(r.candidates.map(recipeIdentity)));
    }
  }
  const added = new Set<string>();
  for (const r of next) {
    const old = prevIdsByTarget.get(r.target.id) ?? new Set<string>();
    for (const c of r.candidates) {
      const id = r.target.id + ':' + recipeIdentity(c);
      if (!old.has(recipeIdentity(c))) added.add(id);
    }
  }
  return added;
}
