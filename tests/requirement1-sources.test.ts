import { describe, expect, it } from 'vitest';
import { buildSampleDeck, traceItem, validateDeck } from '../src/core/index.js';

/** 需求 1：同页保存基础图层与分步项；每项可查来源与所在页；跨页参考可追踪 */
describe('需求1：图层项溯源与所在页', () => {
  const index = validateDeck(buildSampleDeck());

  it('基础图层项可查到讲义出处（书名、页码、图号）', () => {
    const trace = traceItem(index, 'i-dot-base');
    expect(trace.source.book).toContain('几何旧教材');
    expect(trace.source.page).toBe(42);
    expect(trace.homePageId).toBe('p1-main');
    expect(trace.usedOnPages).toContain('p1-main');
  });

  it('分步出现的三角能查到出现/隐藏它的每一条连线', () => {
    const trace = traceItem(index, 'i-triangle');
    const ops = trace.effectsOnEdges.map((e) => `${e.pageId}:${e.edgeId}:${e.op}`);
    expect(ops).toContain('p1-main:e01:show');
    expect(ops).toContain('p1-main:e34:hide');
    expect(ops).toContain('p2-reference:er01:show');
  });

  it('被另一页引用为参考图层时，使用页列表同时包含两页', () => {
    const trace = traceItem(index, 'i-triangle');
    expect(trace.usedOnPages).toEqual(expect.arrayContaining(['p1-main', 'p2-reference']));
    // 归属页不变，仍是原页
    expect(trace.homePageId).toBe('p1-main');
  });

  it('分支圆点与短划同样带出处，且只登记在各自页面', () => {
    expect(traceItem(index, 'i-dot-a').source.note).toContain('路线A');
    expect(traceItem(index, 'i-dash-b').usedOnPages).toEqual(['p1-main']);
  });

  it('缺少出处的图层项无法通过校验', () => {
    const deck = buildSampleDeck();
    deck.items[0]!.source = { book: '', page: 0 };
    expect(() => validateDeck(deck)).toThrow(/出处/);
  });
});
