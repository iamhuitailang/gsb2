import { beforeEach, describe, expect, it } from 'vitest';
import { Store } from '../src/model/store';
import { exampleYJunction } from '../src/model/examples';
import { validateSequence } from '../src/model/sequence';

describe('Store 撤销/重做与接续校验', () => {
  let store: Store;
  beforeEach(() => {
    store = Store.loadExample('y');
  });

  it('Y 示例初始有 3 片且字不丢', () => {
    const { doc } = store.state;
    expect(doc.fragments).toHaveLength(3);
    const chars = doc.fragments.flatMap((f) => f.contents.flatMap((c) => c.cells));
    expect(chars).toHaveLength(20);
  });

  it('整组裁线可撤销并恢复碎片身份与位置', () => {
    const { doc } = store.state;
    const f = doc.fragments[0];
    store.setFragmentTransform(f.id, { dx: 50, dy: 10, flipH: true, flipV: false });

    // 再加一组裁线：右下角切角，两端接纸边且不与 Y 臂交叉，切出一个新面。
    const result = store.addCutGroup('补充分割', [
      { a: { x: 380, y: 320 }, b: { x: 460, y: 250 } },
    ]);
    expect('errors' in result ? result.errors : null).toBeNull();
    const afterCut = store.state.doc.fragments;
    expect(afterCut.length).toBeGreaterThan(3);

    // 撤销裁线组：回到 3 片，且原碎片变换保留。
    store.undo();
    const back = store.state.doc;
    expect(back.fragments).toHaveLength(3);
    const restored = back.fragments.find((x) => x.id === f.id)!;
    expect(restored.transform).toEqual({ dx: 50, dy: 10, flipH: true, flipV: false });

    // 重做恢复。
    store.redo();
    expect(store.state.doc.fragments.length).toBeGreaterThan(3);
  });

  it('接续顺序能查出漏片与重复', () => {
    const { doc } = store.state;
    const s1Frags = doc.fragments
      .filter((f) => f.contents.some((c) => c.segmentId === 'S1'))
      .map((f) => ({
        id: f.id,
        ordinal: f.contents.find((c) => c.segmentId === 'S1')!.ordinal,
      }))
      .sort((a, b) => a.ordinal - b.ordinal);

    // 只加 1 号和 3 号 → 漏 2 号。
    store.appendSequence({ fragmentId: s1Frags[0].id, segmentId: 'S1', ordinal: s1Frags[0].ordinal });
    store.appendSequence({ fragmentId: s1Frags[2].id, segmentId: 'S1', ordinal: s1Frags[2].ordinal });
    let issues = validateSequence(store.state.doc);
    expect(issues.some((i: { kind: string }) => i.kind === 'gap')).toBe(true);

    // 重复加入 1 号 → 重复错误。
    store.appendSequence({ fragmentId: s1Frags[0].id, segmentId: 'S1', ordinal: s1Frags[0].ordinal });
    issues = validateSequence(store.state.doc);
    expect(issues.some((i: { kind: string }) => i.kind === 'duplicate')).toBe(true);

    // 撤销重复加入后，重复错误消失，漏片仍在。
    store.undo();
    issues = validateSequence(store.state.doc);
    expect(issues.some((i: { kind: string }) => i.kind === 'duplicate')).toBe(false);
    expect(issues.some((i: { kind: string }) => i.kind === 'gap')).toBe(true);
  });
});
