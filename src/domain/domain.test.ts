import { describe, expect, it } from 'vitest';
import {
  channelDelta,
  colorDistance,
  enumerateRecipes,
  evaluateRecipe,
  mixColor,
  ratioSignature,
} from './color';
import { diffNewCandidates, searchAllTargets, searchTarget } from './search';
import { PALETTE_A, PALETTE_B } from './seed';
import type { Palette, Recipe } from './types';

const pigmentsA = PALETTE_A.pigments;
const byId = (id: string) => pigmentsA.find((p) => p.id === id)!;

describe('混色模型', () => {
  it('同样总量拆成小剂量得到完全相同的色值（等比拆分不变性）', () => {
    const base: Recipe = { A1: 1, A2: 1, A3: 0, A4: 0 };
    const doubled: Recipe = { A1: 2, A2: 2, A3: 0, A4: 0 };
    const tripled: Recipe = { A1: 3, A2: 3, A3: 0, A4: 0 };
    const split: Recipe = { A1: 3, A2: 1, A3: 1, A4: 1 }; // (A1 3) vs (A2+A3+A4 各1) 另一组对照

    const c1 = mixColor(pigmentsA, base);
    const c2 = mixColor(pigmentsA, doubled);
    const c3 = mixColor(pigmentsA, tripled);

    expect(c2).toEqual(c1);
    expect(c3).toEqual(c1);
    // 不同配比颜色不同，证明不是恒等
    expect(mixColor(pigmentsA, split)).not.toEqual(c1);
  });

  it('等比配方拥有相同配比签名，不同配比签名不同', () => {
    const ids = pigmentsA.map((p) => p.id);
    expect(ratioSignature({ A1: 1, A2: 1, A3: 0, A4: 0 }, ids)).toBe(
      ratioSignature({ A1: 3, A2: 3, A3: 0, A4: 0 }, ids),
    );
    expect(ratioSignature({ A1: 2, A2: 1, A3: 0, A4: 0 }, ids)).not.toBe(
      ratioSignature({ A1: 1, A2: 1, A3: 0, A4: 0 }, ids),
    );
  });

  it('通道差与欧氏距离一致', () => {
    const mixed = mixColor(pigmentsA, { A1: 1, A2: 1, A3: 0, A4: 0 });
    const target = PALETTE_A.targets[0].color;
    const delta = channelDelta(mixed, target);
    const manual = Math.sqrt(delta.r ** 2 + delta.g ** 2 + delta.b ** 2);
    expect(colorDistance(mixed, target)).toBeCloseTo(manual, 10);
  });
});

describe('配方枚举', () => {
  it('四颜料各 0..3 档，共枚举 4^4 - 1 = 255 个非空配方', () => {
    expect(enumerateRecipes(pigmentsA)).toHaveLength(255);
  });

  it('锁定一种颜料后，枚举结果中该颜料剂量恒为 0（无旧候选残留）', () => {
    const locked: Palette = {
      ...PALETTE_A,
      pigments: pigmentsA.map((p) => (p.id === 'A4' ? { ...p, locked: true } : p)),
    };
    const recipes = enumerateRecipes(locked.pigments);
    expect(recipes.every((r) => r.A4 === 0)).toBe(true);
    // 锁定后只剩三种颜料的组合空间
    expect(recipes).toHaveLength(4 ** 3 - 1);
  });

  it('固定用量后只枚举该剂量档', () => {
    const fixed: Palette = {
      ...PALETTE_A,
      pigments: pigmentsA.map((p) => (p.id === 'A1' ? { ...p, fixedDose: 2 } : p)),
    };
    const recipes = enumerateRecipes(fixed.pigments);
    expect(recipes.every((r) => r.A1 === 2)).toBe(true);
  });
});

describe('库存可行性', () => {
  it('超库存配方仍作为候选保留，但标记为不可配成并给出缺料明细', () => {
    // A4 库存只有 1，取 2 份必缺料；颜色仍与纯红目标完全一致
    const result = searchTarget(
      { ...PALETTE_A, targets: [PALETTE_A.targets[1]] },
      1,
    );
    const shortA4 = result.candidates.filter((c) => (c.recipe.A4 ?? 0) > 1);
    expect(shortA4.length).toBeGreaterThan(0);
    for (const c of shortA4) {
      expect(c.feasible).toBe(false);
      expect(c.shortfalls.A4).toBeDefined();
      expect(c.shortfalls.A4.available).toBe(1);
    }
    // 同时存在只用 A1 的可行等价配方
    expect(result.hasFeasible).toBe(true);
    expect(
      result.candidates.some((c) => c.feasible && (c.recipe.A4 ?? 0) === 0),
    ).toBe(true);
  });

  it('纯红目标在容差内有多个不同配比类别', () => {
    const result = searchTarget(
      { ...PALETTE_A, targets: [PALETTE_A.targets[1]] },
      1,
    );
    expect(result.distinctRatioCount).toBeGreaterThan(1);
  });

  it('白色目标在小容差下没有任何解', () => {
    const result = searchTarget(
      { ...PALETTE_A, targets: [PALETTE_A.targets[2]] },
      30,
    );
    expect(result.candidates).toHaveLength(0);
    expect(result.hasFeasible).toBe(false);
  });

  it('锁定参与颜料后，原本可行的目标可能变为无可行解，但缺料候选仍可见', () => {
    const locked: Palette = {
      ...PALETTE_A,
      // 蓝绿目标主要靠 A2/A3，锁住 A3
      pigments: pigmentsA.map((p) => (p.id === 'A3' ? { ...p, locked: true } : p)),
    };
    const before = searchTarget({ ...PALETTE_A, targets: [PALETTE_A.targets[3]] }, 60);
    const after = searchTarget({ ...locked, targets: [PALETTE_A.targets[3]] }, 60);
    expect(before.hasFeasible).toBe(true);
    // 锁 A3 后所有候选都不含 A3
    expect(after.candidates.every((c) => (c.recipe.A3 ?? 0) === 0)).toBe(true);
  });
});

describe('容差放宽', () => {
  it('容差变大时只增不减，并能算出新增候选', () => {
    const tight = searchAllTargets(PALETTE_A, 20);
    const loose = searchAllTargets(PALETTE_A, 80);
    for (let i = 0; i < tight.length; i++) {
      expect(loose[i].candidates.length).toBeGreaterThanOrEqual(tight[i].candidates.length);
    }
    const added = diffNewCandidates(tight, loose);
    expect(added.size).toBeGreaterThan(0);
  });

  it('锁定颜料导致结果收缩时，不把旧候选误标为新增', () => {
    const normal = searchAllTargets(PALETTE_A, 60);
    const locked: Palette = {
      ...PALETTE_A,
      pigments: pigmentsA.map((p) => (p.id === 'A4' ? { ...p, locked: true } : p)),
    };
    const afterLock = searchAllTargets(locked, 60);
    const added = diffNewCandidates(normal, afterLock);
    // 锁定是纯收缩，不应有新增
    expect(added.size).toBe(0);
  });
});

describe('两只调色盘', () => {
  it('两盘都预置了无解的白色目标与至少一个可配成目标', () => {
    for (const palette of [PALETTE_A, PALETTE_B]) {
      const results = searchAllTargets(palette, 30);
      const white = results.find((r) => r.target.id.endsWith('T3'))!;
      expect(white.candidates).toHaveLength(0);
      expect(results.some((r) => r.hasFeasible)).toBe(true);
    }
  });

  it('evaluateRecipe 对锁定颜料按可用量 0 处理', () => {
    const lockedPigments = pigmentsA.map((p) =>
      p.id === 'A1' ? { ...p, locked: true } : p,
    );
    const c = evaluateRecipe(
      lockedPigments,
      { A1: 1, A2: 0, A3: 0, A4: 0 },
      byId('A1').color,
    );
    expect(c.feasible).toBe(false);
    expect(c.shortfalls.A1.available).toBe(0);
  });
});
