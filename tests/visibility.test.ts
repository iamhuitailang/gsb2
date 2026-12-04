import { describe, expect, it } from 'vitest';
import { createSampleTree } from '../src/a11y/sample';
import { evaluateVisibility, readingList, visibleList } from '../src/a11y/visibility';

describe('可见性判定', () => {
  it('只供辅助阅读：视觉隐藏但读屏收录', () => {
    const info = evaluateVisibility(createSampleTree());
    const caption = info.get('figure-caption')!;
    expect(caption.visuallyVisible).toBe(false);
    expect(caption.inReadingOrder).toBe(true);
  });

  it('装饰：视觉可见，读屏只跳过本块，不连带子项', () => {
    const info = evaluateVisibility(createSampleTree());
    expect(info.get('figure-image')!.visuallyVisible).toBe(true);
    expect(info.get('figure-image')!.inReadingOrder).toBe(false);

    // 装饰节点若有普通子项，子项仍应单独出现在阅读清单里
    const tree = createSampleTree();
    tree[1].children.find((n) => n.id === 'figure-image')!.children.push({
      id: 'deco-child',
      title: '装饰图里的普通链接',
      text: '链接文字',
      visibility: 'normal',
      nameRefs: [],
      children: [],
    });
    const info2 = evaluateVisibility(tree);
    expect(info2.get('deco-child')!.inReadingOrder).toBe(true);
    expect(info2.get('deco-child')!.hiddenBy).toBeNull();
  });

  it('完全隐藏：子项自身是普通节点也被祖先遮住，并指出遮挡层', () => {
    const info = evaluateVisibility(createSampleTree());
    const oldNote = info.get('old-note')!;
    expect(oldNote.own).toBe('normal');
    expect(oldNote.visuallyVisible).toBe(false);
    expect(oldNote.inReadingOrder).toBe(false);
    expect(oldNote.hiddenBy?.id).toBe('intro-hidden-wrap');
  });

  it('普通节点在阅读清单与视觉清单中都出现', () => {
    const tree = createSampleTree();
    const readingIds = readingList(tree).map((n) => n.id);
    const visualIds = visibleList(tree).map((n) => n.id);
    expect(readingIds).toContain('intro-heading');
    expect(visualIds).toContain('intro-heading');
    // 被完全隐藏的整块在两份清单里都不出现
    expect(readingIds).not.toContain('intro-hidden-wrap');
    expect(readingIds).not.toContain('old-note');
    expect(visualIds).not.toContain('old-note');
  });
});
