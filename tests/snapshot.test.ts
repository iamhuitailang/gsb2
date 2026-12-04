import { describe, expect, it } from 'vitest';
import { createSampleTree } from '../src/a11y/sample';
import { moveNode, removeNode } from '../src/a11y/tree';
import { diffLists, takeSnapshot } from '../src/a11y/snapshot';

describe('阅读清单快照与对比', () => {
  it('拖动后对比出 moved，删除后对比出 removed', () => {
    const tree = createSampleTree();
    const before = takeSnapshot(tree, '改动前');

    const moved = moveNode(tree, 'toc-note', 'intro', 'child').tree;
    const afterMove = takeSnapshot(moved, '拖动后');
    const moveDiff = diffLists(before.reading, afterMove.reading);
    const tocNoteRow = moveDiff.find((r) => r.id === 'toc-note')!;
    expect(tocNoteRow.status).toBe('moved');

    const pruned = removeNode(moved, 'figure-btn-desc');
    const afterDelete = takeSnapshot(pruned, '删除后');
    const deleteDiff = diffLists(afterMove.reading, afterDelete.reading);
    expect(deleteDiff.find((r) => r.id === 'figure-btn-desc')!.status).toBe('removed');
    // 按钮本身没删，但朗读名从「查看大图」变成占位提示
    const buttonRow = deleteDiff.find((r) => r.id === 'figure-button')!;
    expect(buttonRow.before).toBe('查看大图');
    expect(buttonRow.after).toContain('缺失');
  });

  it('新增节点在 diff 中标记为 added', () => {
    const before = takeSnapshot(createSampleTree(), '前');
    const tree = createSampleTree();
    tree.push({
      id: 'new-block',
      title: '新块',
      text: '新来的',
      visibility: 'normal',
      nameRefs: [],
      children: [],
    });
    const after = takeSnapshot(tree, '后');
    const row = diffLists(before.reading, after.reading).find((r) => r.id === 'new-block')!;
    expect(row.status).toBe('added');
  });
});
