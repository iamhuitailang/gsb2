import { describe, expect, it } from 'vitest';
import {
  buildSampleDeck,
  findShortestDivergentRoutes,
  Navigator,
  validateDeck,
} from '../src/core/index.js';

/** 需求 4：不同路径抵达同一步骤但样貌不同时，给出两段最短操作过程并可回放对照 */
describe('需求4：同步骤异样貌的最短双路径', () => {
  const index = validateDeck(buildSampleDeck());
  const pageId = 'p1-main';

  it('会合步骤 s4 存在样貌分歧，差异项正是三角', () => {
    const report = findShortestDivergentRoutes(index, pageId, 's4-merge');
    expect(report).not.toBeNull();
    expect(report!.stepId).toBe('s4-merge');
    expect(report!.differingItemIds).toEqual(['i-triangle']);
  });

  it('两段路径都是最短（各 3 步），操作标签可直接展示', () => {
    const report = findShortestDivergentRoutes(index, pageId, 's4-merge')!;
    expect(report.routeA.edgePath).toHaveLength(3);
    expect(report.routeB.edgePath).toHaveLength(3);
    expect(report.routeA.operationLabels.at(-1)).toContain('保留三角');
    expect(report.routeB.operationLabels.at(-1)).toContain('隐藏三角');
  });

  it('两条路线回放后画面确有差异，且分支符号均已回收', () => {
    const report = findShortestDivergentRoutes(index, pageId, 's4-merge')!;
    const navA = new Navigator(index, pageId);
    const viewA = navA.replay(report.routeA.edgePath.map((e) => e.id));
    const navB = new Navigator(index, pageId);
    const viewB = navB.replay(report.routeB.edgePath.map((e) => e.id));

    expect(viewA.visibleItemIds).toContain('i-triangle');
    expect(viewB.visibleItemIds).not.toContain('i-triangle');
    expect(viewA.branchScopedItemIds).toEqual([]);
    expect(viewB.branchScopedItemIds).toEqual([]);
  });

  it('不指定目标步骤时自动扫描出第一个分歧点', () => {
    const report = findShortestDivergentRoutes(index, pageId);
    expect(report?.stepId).toBe('s4-merge');
  });

  it('没有分歧的页面返回 null（练习页只有一条路线）', () => {
    expect(findShortestDivergentRoutes(index, 'p2-reference')).toBeNull();
  });
});
