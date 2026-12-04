import { describe, expect, it } from 'vitest';
import { createSampleTree } from '../src/a11y/sample';
import { moveNode, removeNode, ancestorIds } from '../src/a11y/tree';
import { diagnoseNames, resolveName } from '../src/a11y/name';

describe('拖动与引用稳定性', () => {
  it('把被引用的说明拖到别处，引用仍指向同一来源', () => {
    const tree = createSampleTree();
    // share-icon 引用目录里的 toc-note；把 toc-note 拖到介绍区顶部
    const moved = moveNode(tree, 'toc-note', 'intro', 'child');
    expect(moved.moved).toBe(true);
    const resolved = resolveName(moved.tree, 'share-icon')!;
    expect(resolved.spoken).toBe('更新于本周二');
    expect(resolved.segments[0].sourceId).toBe('toc-note');
    expect(diagnoseNames(moved.tree).filter((i) => i.kind === 'dangling')).toHaveLength(0);
  });

  it('拒绝把节点拖进自己的子树', () => {
    const tree = createSampleTree();
    const result = moveNode(tree, 'intro', 'old-note', 'child');
    expect(result.moved).toBe(false);
    expect(ancestorIds(tree, 'old-note')).toContain('intro');
  });

  it('真正删掉来源后，持有引用的标记被列为受影响项', () => {
    const tree = createSampleTree();
    const pruned = removeNode(tree, 'toc-note');
    const issues = diagnoseNames(pruned);
    const dangling = issues.filter((i) => i.kind === 'dangling');
    expect(dangling).toHaveLength(2); // share-icon 与 toc-multi 都引用了 toc-note
    const owners = dangling.map((i) => i.ownerId).sort();
    expect(owners).toEqual(['share-icon', 'toc-multi']);
    // 受影响标记的朗读名保留占位，而不是静默丢掉
    expect(resolveName(pruned, 'share-icon')!.spoken).toContain('缺失');
  });
});
