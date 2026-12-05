import { describe, expect, it } from 'vitest';
import {
  buildSampleDeck,
  findBranchLeaks,
  foldPath,
  Navigator,
  validateDeck,
} from '../src/core/index.js';

/** 需求 2：分支切换时 inherited 继承状态、branch 仅属于本分支；返回共同步骤无残留 */
describe('需求2：继承状态与分支图层回收', () => {
  const index = validateDeck(buildSampleDeck());
  const pageId = 'p1-main';

  it('三角作为 inherited 项，沿共同步骤继承显示状态', () => {
    const nav = new Navigator(index, pageId);
    expect(nav.view.visibleItemIds).toEqual(['i-dot-base']);
    nav.advance('e01');
    expect(nav.view.visibleItemIds).toEqual(['i-dot-base', 'i-triangle']);
    expect(nav.view.inheritedVisibleItemIds).toEqual(['i-triangle']);
  });

  it('路线A 的圆点是 branch 项，只在路线A 内可见', () => {
    const nav = new Navigator(index, pageId);
    nav.advance('e01');
    nav.advance('e12');
    expect(nav.view.visibleItemIds).toContain('i-dot-a');
    expect(nav.view.branchScopedItemIds).toEqual(['i-dot-a']);
    // 路线B 的短划绝不出现在路线A 画面里
    expect(nav.view.visibleItemIds).not.toContain('i-dash-b');
  });

  it('从路线A 会合回共同步骤：分支圆点被自动回收，三角保留', () => {
    const nav = new Navigator(index, pageId);
    nav.advance('e01');
    nav.advance('e12');
    const view = nav.advance('e24');
    expect(view.visibleItemIds).toEqual(['i-dot-base', 'i-triangle']);
    expect(view.branchScopedItemIds).toEqual([]);
    expect(nav.transition?.reclaimedItemIds).toEqual(['i-dot-a']);
  });

  it('从路线B 会合：短划回收，且三角按该分支的显式操作被隐藏', () => {
    const nav = new Navigator(index, pageId);
    nav.advance('e01');
    nav.advance('e13');
    const view = nav.advance('e34');
    expect(view.visibleItemIds).toEqual(['i-dot-base']);
    expect(view.branchScopedItemIds).toEqual([]);
    expect(nav.transition?.reclaimedItemIds).toEqual(['i-dash-b']);
  });

  it('走完路线A 再返回共同步骤切到路线B：前一条分支不留下任何图层', () => {
    const nav = new Navigator(index, pageId);
    nav.advance('e01');
    nav.advance('e12');
    nav.advance('e24'); // 已会合，i-dot-a 被回收
    // 直接回到分叉前的共同步骤，再走路线B
    nav.goTo('s1-triangle');
    expect(nav.view.visibleItemIds).toEqual(['i-dot-base', 'i-triangle']);
    nav.advance('e13');
    const view = nav.view;
    expect(view.visibleItemIds).toContain('i-dash-b');
    expect(view.visibleItemIds).not.toContain('i-dot-a');
  });

  it('回退操作按路径重折叠，分支图层同样不残留', () => {
    const nav = new Navigator(index, pageId);
    nav.advance('e01');
    nav.advance('e12');
    nav.back();
    expect(nav.view.visibleItemIds).toEqual(['i-dot-base', 'i-triangle']);
    expect(nav.view.branchScopedItemIds).toEqual([]);
  });

  it('全路径巡检：任何共同步骤上都不存在分支图层残留', () => {
    expect(findBranchLeaks(index, pageId)).toEqual([]);
  });

  it('纯函数折叠：同一路径多次计算结果完全一致', () => {
    const path = ['e01', 'e13', 'e34'].map((id) =>
      index.pages.get(pageId)!.page.edges.find((e) => e.id === id)!,
    );
    const v1 = foldPath(index, pageId, path);
    const v2 = foldPath(index, pageId, path);
    expect(v1).toEqual(v2);
  });

  it('非法结构：会合连线上声明 branch Effect 会被校验拒绝', () => {
    const deck = buildSampleDeck();
    const page = deck.pages.find((p) => p.id === pageId)!;
    page.edges.find((e) => e.id === 'e24')!.effects.push({
      itemId: 'i-dot-a',
      op: 'show',
      scope: 'branch',
    });
    expect(() => validateDeck(deck)).toThrow(/会合/);
  });
});
