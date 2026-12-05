import { describe, expect, it } from 'vitest';
import {
  applySourceUpdateDecisions,
  buildSampleDeck,
  extractFragment,
  listSourceChangeImpact,
  validateDeck,
  type DeckIndex,
} from '../src/core/index.js';

/** 需求 3：中间步骤抽取复用只带实际需要的项；来源改动可列影响并逐项选择更新 */
describe('需求3：片段抽取复用与来源变更影响', () => {
  // 每个用例独立建包，避免来源改动在用例间互相污染
  const freshIndex = (): DeckIndex => validateDeck(buildSampleDeck());

  it('抽取路线A 中间步骤：只含该画面实际可见项，不含路线B 的短划', () => {
    const index = freshIndex();
    const fragment = extractFragment(index, 'p1-main', 's2-a-dot', 'frag-a');
    expect(fragment.requiredItemIds.sort()).toEqual(['i-dot-a', 'i-dot-base', 'i-triangle']);
    expect(fragment.requiredItemIds).not.toContain('i-dash-b');
    // 前置图层只保留基础圆点
    expect(fragment.prerequisiteItemIds).toEqual(['i-dot-base']);
    // 带着最短操作路径
    expect(fragment.edgePath.map((e) => e.id)).toEqual(['e01', 'e12']);
  });

  it('抽取会合步骤的片段：前置图层与可见项均不含任何分支残留', () => {
    const index = freshIndex();
    const fragment = extractFragment(index, 'p1-main', 's4-merge', 'frag-merge-via-a');
    expect(fragment.requiredItemIds).toContain('i-triangle');
    expect(fragment.requiredItemIds).not.toContain('i-dot-a');
    expect(fragment.requiredItemIds).not.toContain('i-dash-b');
  });

  it('来源标记改动后可以列出所有受影响的复用处', () => {
    const index = freshIndex();
    const fragA = extractFragment(index, 'p1-main', 's2-a-dot', 'frag-a');
    const fragB = extractFragment(index, 'p1-main', 's3-b-dash', 'frag-b');
    const triangle = index.deck.items.find((i) => i.id === 'i-triangle')!;
    triangle.source = { ...triangle.source, page: 58, note: '勘误后改注第58页' };

    const impacts = listSourceChangeImpact(index, [fragA, fragB], ['i-triangle']);
    expect(impacts).toHaveLength(2);
    expect(impacts.map((x) => x.fragmentId).sort()).toEqual(['frag-a', 'frag-b']);
    for (const impact of impacts) {
      expect(impact.oldSource.page).toBe(42);
      expect(impact.newSource.page).toBe(58);
    }
  });

  it('逐项选择：update 跟随新出处，keep 钉住旧出处', () => {
    const index = freshIndex();
    const fragA = extractFragment(index, 'p1-main', 's2-a-dot', 'frag-a');
    const triangle = index.deck.items.find((i) => i.id === 'i-triangle')!;
    triangle.source = { ...triangle.source, page: 58 };

    const impacts = listSourceChangeImpact(index, [fragA], ['i-triangle']);
    expect(impacts).toHaveLength(1);

    const updated = applySourceUpdateDecisions(index, [fragA], {
      'i-triangle': 'update',
      'i-dot-a': 'keep',
    })[0]!;
    expect(updated.sourceSnapshots['i-triangle']!.page).toBe(58);
    expect(updated.pinned['i-triangle']).toBe(false);
    // 未发生变化的项选择 keep 也不会报错，保持原样
    expect(updated.sourceSnapshots['i-dot-a']!.page).toBe(42);

    const kept = applySourceUpdateDecisions(index, [fragA], { 'i-triangle': 'keep' })[0]!;
    expect(kept.sourceSnapshots['i-triangle']!.page).toBe(42);
    expect(kept.pinned['i-triangle']).toBe(true);

    // 钉住的复用处不再出现在后续影响列表里
    const secondRound = listSourceChangeImpact(index, [kept], ['i-triangle']);
    expect(secondRound).toHaveLength(0);
  });
});
