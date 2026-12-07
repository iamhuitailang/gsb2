import { describe, expect, it } from 'vitest';
import { pt } from '../src/geometry/primitives';
import { subdivide } from '../src/geometry/subdivision';
import { exampleHeadLine, exampleYJunction } from '../src/model/examples';

describe('平面细分', () => {
  it('无裁线时只有一个内部面', () => {
    const sub = subdivide({ width: 460, height: 320 }, []);
    expect(sub.faces).toHaveLength(1);
    expect(sub.faces[0]).toHaveLength(4);
  });

  it('一条贯穿纸的裁线分出两片', () => {
    const sub = subdivide(
      { width: 100, height: 100 },
      [{ a: pt(0, 50), b: pt(100, 50) }],
    );
    expect(sub.faces).toHaveLength(2);
  });

  it('Y 形交点（三条线同点汇合、无交叉）恰好分三片', () => {
    const doc = exampleYJunction();
    const cuts = doc.cutGroups.flatMap((g) => g.segments);
    const sub = subdivide(doc.paper, cuts);
    expect(sub.faces).toHaveLength(3);
    // 每片面积都为正，且互不重叠地铺满纸。
    const area = sub.faces.reduce((sum, poly) => {
      let a = 0;
      for (let i = 0; i < poly.length; i++) {
        const p = poly[i];
        const q = poly[(i + 1) % poly.length];
        a += p.x * q.y - q.x * p.y;
      }
      return sum + Math.abs(a / 2);
    }, 0);
    expect(area).toBeCloseTo(doc.paper.width * doc.paper.height, 5);
  });

  it('悬空线头（T 形）只分一次：不会造出零面积假碎片', () => {
    const sub = subdivide(
      { width: 100, height: 100 },
      [
        { a: pt(0, 50), b: pt(100, 50) },
        { a: pt(50, 50), b: pt(50, 80) },
      ],
    );
    // 横线把纸分成上下两片；竖线一头悬空，不再额外分面，也不产生零面积片。
    expect(sub.faces).toHaveLength(2);
    expect(sub.faces.every((f) => f.length >= 3)).toBe(true);
  });

  it('T 形横线两侧都接边时，竖悬空线不产生假面', () => {
    const sub = subdivide(
      { width: 100, height: 100 },
      [
        { a: pt(0, 50), b: pt(100, 50) },
        { a: pt(50, 20), b: pt(50, 50) },
        { a: pt(50, 50), b: pt(50, 80) },
      ],
    );
    expect(sub.faces).toHaveLength(2);
  });

  it('段首线示例的裁线在交点处相接，仍为合法细分', () => {
    const doc = exampleHeadLine();
    const cuts = doc.cutGroups.flatMap((g) => g.segments);
    const sub = subdivide(doc.paper, cuts);
    expect(sub.faces.length).toBeGreaterThanOrEqual(2);
    expect(sub.cutEdges.length).toBeGreaterThanOrEqual(2);
  });
});
