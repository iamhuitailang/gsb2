import { describe, expect, it } from 'vitest';
import { buildSampleDeck, validateDeck } from '../src/core/index.js';

/** 结构护栏：坏数据必须在校验阶段被拒绝，而不是在回放时静默出错 */
describe('结构校验负向用例', () => {
  it('连线引用不存在的图层项会被拒绝', () => {
    const deck = buildSampleDeck();
    deck.pages[0]!.edges[0]!.effects.push({
      itemId: 'i-ghost',
      op: 'show',
      scope: 'inherited',
    });
    expect(() => validateDeck(deck)).toThrow(/不存在的图层项/);
  });

  it('跨页参考图层未登记 referencedItemIds 时拒绝 branch 引用', () => {
    const deck = buildSampleDeck();
    const page2 = deck.pages.find((p) => p.id === 'p2-reference')!;
    page2.steps.push({ id: 'r2-bad', parentId: 'r1-show-ref', title: '坏分支', branchId: 'branch-x' });
    page2.edges.push({
      id: 'er-bad',
      from: 'r1-show-ref',
      to: 'r2-bad',
      label: '错误引用',
      effects: [{ itemId: 'i-dot-a', op: 'show', scope: 'branch' }],
    });
    expect(() => validateDeck(deck)).toThrow(/referencedItemIds/);
  });

  it('没有根步骤的页面会被拒绝', () => {
    const deck = buildSampleDeck();
    deck.pages[0]!.steps[0]!.parentId = 's1-triangle';
    expect(() => validateDeck(deck)).toThrow(/根步骤|不可达|父步骤/);
  });

  it('跨分支直接连线（绕过会合步骤）会被拒绝', () => {
    const deck = buildSampleDeck();
    const page1 = deck.pages.find((p) => p.id === 'p1-main')!;
    page1.edges.push({
      id: 'e-cross',
      from: 's2-a-dot',
      to: 's3-b-dash',
      label: '直接跨分支',
      effects: [],
    });
    expect(() => validateDeck(deck)).toThrow(/跨分支/);
  });
});
