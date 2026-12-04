import { describe, expect, it } from 'vitest';
import { createSampleTree } from '../src/a11y/sample';
import { diagnoseNames, duplicateTextSources, expandRefChain, resolveAllNames, resolveName } from '../src/a11y/name';

describe('朗读名称解析', () => {
  it('多来源引用按 nameRefs 顺序拼接', () => {
    const resolved = resolveName(createSampleTree(), 'toc-multi')!;
    expect(resolved.segments.map((s) => s.sourceId)).toEqual(['toc-heading', 'toc-note']);
    expect(resolved.spoken).toBe('文档目录更新于本周二');
  });

  it('按钮引用只供辅助阅读的短说明', () => {
    const resolved = resolveName(createSampleTree(), 'figure-button')!;
    expect(resolved.spoken).toBe('查看大图');
    expect(resolved.issues).toHaveLength(0);
  });

  it('同名来源可被找出，引用其中一个会告警', () => {
    const dupes = duplicateTextSources(createSampleTree());
    const group = dupes.get('秋日公园里的长椅与落叶')!;
    expect(group.map((n) => n.id).sort()).toEqual(['caption-dup', 'figure-caption']);

    // 让分享图标改引 figure-caption：它的文字与 caption-dup 完全相同
    const tree = createSampleTree();
    tree[1].children.find((n) => n.id === 'share-icon')!.nameRefs = ['figure-caption'];
    const issues = diagnoseNames(tree).filter((i) => i.kind === 'duplicate-source');
    expect(issues).toHaveLength(1);
    expect(issues[0].ownerId).toBe('share-icon');
    expect(issues[0].targetId).toBe('figure-caption');
  });

  it('引用成环与自引都能定位', () => {
    const issues = diagnoseNames(createSampleTree());
    const cycles = issues.filter((i) => i.kind === 'cycle');
    expect(cycles.some((i) => i.ownerId === 'cyclic-a')).toBe(true);
    const chain = expandRefChain(createSampleTree(), 'cyclic-a');
    expect(chain.cycle).not.toBeNull();

    const selfRefTree = createSampleTree();
    selfRefTree[0].nameRefs = ['intro'];
    const selfIssues = diagnoseNames(selfRefTree).filter((i) => i.kind === 'self-cycle');
    expect(selfIssues).toHaveLength(1);
    expect(selfIssues[0].ownerId).toBe('intro');
  });

  it('失效引用在朗读名中保留占位片段', () => {
    const tree = createSampleTree();
    tree[0].nameRefs = ['gone-id'];
    const resolved = resolveName(tree, 'intro')!;
    expect(resolved.segments[0].ok).toBe(false);
    expect(resolved.issues[0].kind).toBe('dangling');
  });

  it('没有引用时朗读名回退到自身文字', () => {
    const names = resolveAllNames(createSampleTree());
    expect(names.get('intro-heading')!.spoken).toBe('产品介绍');
  });
});
