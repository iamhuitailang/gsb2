import { describe, expect, it } from 'vitest';
import { pt } from '../src/geometry/primitives';
import { subdivide } from '../src/geometry/subdivision';
import { exampleHeadLine, exampleYJunction } from '../src/model/examples';
import { rebuildFragments } from '../src/model/fragments';
import { PaperDocument } from '../src/model/types';

const build = (doc: PaperDocument) => {
  const cuts = doc.cutGroups.flatMap((g) => g.segments);
  const sub = subdivide(doc.paper, cuts);
  const counter = { next: 1 };
  return rebuildFragments(doc, sub, undefined, counter);
};

describe('碎片与格子', () => {
  it('Y 形示例：每个字恰好归属于一片，无丢失', () => {
    const doc = exampleYJunction();
    const fragments = build(doc);
    const totalChars = doc.segments.reduce((n, s) => n + [...s.text].length, 0);
    const placed = fragments.flatMap((f) => f.contents.flatMap((c) => c.cells));
    expect(placed).toHaveLength(totalChars);
    const keys = placed.map((c) => `${c.segmentId}:${c.index}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('同一段被切多片时按阅读端编号：start 左→右，end 右→左', () => {
    const doc = exampleYJunction();
    const fragments = build(doc);

    const s1 = fragments
      .filter((f) => f.contents.some((c) => c.segmentId === 'S1'))
      .map((f) => f.contents.find((c) => c.segmentId === 'S1')!);
    const s2 = fragments
      .filter((f) => f.contents.some((c) => c.segmentId === 'S2'))
      .map((f) => f.contents.find((c) => c.segmentId === 'S2')!);

    expect(s1.length).toBeGreaterThan(1);
    expect(s2.length).toBeGreaterThan(1);
    const ordinals = (list: typeof s1) => list.map((c) => c.ordinal).sort((a, b) => a - b);
    expect(ordinals(s1)).toEqual(s1.map((_, i) => i + 1));
    expect(ordinals(s2)).toEqual(s2.map((_, i) => i + 1));

    // start 段：1 号片在最左；end 段：1 号片在最右。
    const leftmost = (cells: { x: number }[]) => Math.min(...cells.map((c) => c.x));
    const s1Ordered = [...s1].sort((a, b) => a.ordinal - b.ordinal);
    expect(leftmost(s1Ordered[0].cells)).toBeLessThan(leftmost(s1Ordered[1].cells));
    const s2Ordered = [...s2].sort((a, b) => a.ordinal - b.ordinal);
    expect(leftmost(s2Ordered[0].cells)).toBeGreaterThan(leftmost(s2Ordered[1].cells));
  });

  it('段首线示例：贴着裁线的段首格标为存疑', () => {
    const doc = exampleHeadLine();
    const fragments = build(doc);
    const all = fragments.flatMap((f) => f.contents.flatMap((c) => c.cells));
    const head = all.find((c) => c.segmentId === 'H1' && c.index === 0)!;
    expect(head.doubtful).toBe(true);
    // 非段首、离裁线远的格子不标存疑。
    const tail = all.find((c) => c.segmentId === 'H1' && c.index === 7)!;
    expect(tail.doubtful).toBe(false);
  });

  it('重裁后格子签名不变的碎片继承原 id 与桌面变换', () => {
    const doc = exampleYJunction();
    const cuts = doc.cutGroups.flatMap((g) => g.segments);
    const sub1 = subdivide(doc.paper, cuts);
    const counter = { next: 1 };
    const first = rebuildFragments(doc, sub1, undefined, counter);
    const target = first.find((f) => f.contents.some((c) => c.segmentId === 'S1'))!;
    target.transform = { dx: 40, dy: -20, flipH: true, flipV: false };

    // 再补一条右下角切角（两端都在纸边、不经过任何格子），只切开不含字的角落。
    const moreCuts = [...cuts, { a: pt(380, 320), b: pt(460, 250) }];
    const sub2 = subdivide(doc.paper, moreCuts);
    const second = rebuildFragments(doc, sub2, first, counter);

    const inherited = second.find((f) => f.id === target.id);
    expect(inherited).toBeDefined();
    expect(inherited!.transform).toEqual({ dx: 40, dy: -20, flipH: true, flipV: false });
    expect(inherited!.cellSignature).toEqual(target.cellSignature);
  });
});
