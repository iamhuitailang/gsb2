import { describe, expect, it } from 'vitest';
import { pt } from '../src/geometry/primitives';
import { validateCuts, clipSegmentToPolygon, mapDesktopCutToPaper } from '../src/model/cuts';

describe('裁线校验', () => {
  const paper = { width: 100, height: 100 };

  it('内部交叉被拒绝', () => {
    const r = validateCuts(paper, [], [
      { a: pt(0, 0), b: pt(100, 100) },
      { a: pt(0, 100), b: pt(100, 0) },
    ]);
    expect(r.ok).toBe(false);
    expect(r.errors.join()).toContain('交叉');
  });

  it('T/Y 形端点汇合允许', () => {
    const r = validateCuts(paper, [], [
      { a: pt(0, 50), b: pt(50, 50) },
      { a: pt(50, 50), b: pt(50, 100) },
      { a: pt(50, 50), b: pt(100, 20) },
    ]);
    expect(r.ok).toBe(true);
  });

  it('共线重叠被拒绝', () => {
    const r = validateCuts(paper, [], [
      { a: pt(10, 50), b: pt(90, 50) },
      { a: pt(40, 50), b: pt(100, 50) },
    ]);
    expect(r.ok).toBe(false);
  });

  it('超出纸样被拒绝', () => {
    const r = validateCuts(paper, [], [{ a: pt(-1, 10), b: pt(100, 10) }]);
    expect(r.ok).toBe(false);
  });
});

describe('桌面裁线映回与多边形裁剪', () => {
  it('平移逆映射正确', () => {
    const c = pt(100, 100);
    const tr = { dx: 30, dy: -10, flipH: false, flipV: false };
    const back = mapDesktopCutToPaper(
      { a: pt(110, 100), b: pt(140, 100) },
      c,
      tr,
    );
    expect(back.a).toEqual(pt(80, 110));
    expect(back.b).toEqual(pt(110, 110));
  });

  it('水平翻转后逆映射对称', () => {
    const c = pt(100, 100);
    const tr = { dx: 0, dy: 0, flipH: true, flipV: false };
    const back = mapDesktopCutToPaper(
      { a: pt(110, 100), b: pt(120, 100) },
      c,
      tr,
    );
    expect(back.a).toEqual(pt(90, 100));
    expect(back.b).toEqual(pt(80, 100));
  });

  it('线段裁剪到矩形内部', () => {
    const square = [pt(0, 0), pt(100, 0), pt(100, 100), pt(0, 100)];
    const clipped = clipSegmentToPolygon({ a: pt(-20, 50), b: pt(120, 50) }, square);
    expect(clipped).not.toBeNull();
    expect(clipped!.a).toEqual(pt(0, 50));
    expect(clipped!.b).toEqual(pt(100, 50));
  });
});
