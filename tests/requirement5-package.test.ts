import { describe, expect, it } from 'vitest';
import {
  buildSampleDeck,
  canonicalize,
  exportDemoPackage,
  fnv1a32,
  importAndVerifyDemoPackage,
  validateDeck,
  type DemoPackage,
} from '../src/core/index.js';

/** 需求 5：内置三角会合样例；导出包带路径与前置图层，重开仍能复现 */
describe('需求5：演示包导出与重开复现', () => {
  const index = validateDeck(buildSampleDeck());

  it('导出包收录两条分支叶子路径与 s4 的两段最短对照路径', () => {
    const pkg = exportDemoPackage(index.deck, index);
    const main = pkg.replays.find((r) => r.pageId === 'p1-main')!;
    const names = main.paths.map((p) => p.name);
    expect(names).toContain('最短对照路线A');
    expect(names).toContain('最短对照路线B');
    // 每条记录都带前置图层
    for (const recorded of main.paths) {
      expect(recorded.prerequisiteItemIds).toEqual(['i-dot-base']);
      expect(recorded.edgeIds.length).toBeGreaterThan(0);
    }
  });

  it('原样重开：结构、校验和、全部路径画面复现通过', () => {
    const pkg = exportDemoPackage(index.deck, index);
    const result = importAndVerifyDemoPackage(structuredClone(pkg));
    expect(result.ok).toBe(true);
    expect(result.failures).toEqual([]);
  });

  it('改动包内任意数据后校验和失配，复现被拒绝', () => {
    const pkg: DemoPackage = structuredClone(exportDemoPackage(index.deck, index));
    pkg.deck.items[0]!.x = 999;
    const result = importAndVerifyDemoPackage(pkg);
    expect(result.ok).toBe(false);
    expect(result.failures.join()).toContain('校验和');
  });

  it('篡改预期画面签名（重算校验和掩盖）会在画面复现环节被抓到', () => {
    const pkg: DemoPackage = structuredClone(exportDemoPackage(index.deck, index));
    const main = pkg.replays.find((r) => r.pageId === 'p1-main')!;
    main.paths[0]!.expectedVisibleItemIds.push('i-dash-b');
    // 重新计算校验和，证明复现校验不依赖校验和这一道防线
    pkg.checksum = fnv1a32(canonicalize({ deck: pkg.deck, replays: pkg.replays }));

    const result = importAndVerifyDemoPackage(pkg);
    expect(result.ok).toBe(false);
    expect(result.failures.join()).toContain('画面复现不一致');
  });

  it('JSON 序列化/反序列化往返后仍可复现（模拟重开文件）', () => {
    const pkg = exportDemoPackage(index.deck, index);
    const reopened = JSON.parse(JSON.stringify(pkg)) as DemoPackage;
    expect(importAndVerifyDemoPackage(reopened).ok).toBe(true);
  });
});
