import { describe, expect, it } from 'vitest';
import { createInitialState } from '../src/domain/fixtures';
import { cellCenterScreen } from '../src/domain/geometry';
import { hitTest, markersAtCell, tileById } from '../src/domain/selection';
import { buildReport, recordDecision } from '../src/domain/seam';

describe('初始数据完整性', () => {
  it('三块编号格图，C 为四角异码长方片', () => {
    const s = createInitialState();
    expect(s.tiles.map((t) => t.id)).toEqual(['A', 'B', 'C']);
    const c = tileById(s, 'C')!;
    expect(c.cols).toBe(8);
    expect(c.rows).toBe(5);
    expect([c.cells[0][0].code, c.cells[0][7].code, c.cells[4][7].code, c.cells[4][0].code]).toEqual([
      'C-NW',
      'C-NE',
      'C-SE',
      'C-SW',
    ]);
    const codes = new Set(['C-NW', 'C-NE', 'C-SE', 'C-SW']);
    expect(codes.size).toBe(4);
  });

  it('存在半枚覆盖的跨边标记与被遮一半的细标记', () => {
    const s = createInitialState();
    const half = s.markers.filter((m) => m.fragments.some((f) => f.coverage === 0.5));
    expect(half.map((m) => m.id).sort()).toEqual(['M-H1', 'M-S1A', 'M-S1B', 'M-S2A']);
  });
});

describe('重合区域双来源拾取与锁层（需求 2）', () => {
  it('A/B 重合格一次点击返回两条来源，按 zOrder 上到下排序', () => {
    const s = createInitialState();
    const a = tileById(s, 'A')!;
    // A 原点 (48,96)、B 原点 (216,132)，格宽 44；取 A 的 (4,2) 格中心，
    // 其屏幕点 (246,204) 同时落在 B 的局部范围内（B 覆盖屏幕 x[216,480] y[132,396]）
    const screen = cellCenterScreen(a.transform, a.cols, a.rows, 4, 2);
    const hits = hitTest(s, screen);
    const tileIds = hits.map((h) => h.tileId);
    expect(tileIds).toContain('A');
    expect(tileIds).toContain('B');
    expect(hits[0].zOrder).toBeGreaterThanOrEqual(hits[1].zOrder);
    // 每条来源都带当时的变换快照与格码
    for (const h of hits) {
      expect(h.transformSnapshot).toHaveProperty('rotation');
      expect(h.cellCode).toMatch(/^[ABC]-/);
    }
  });

  it('锁住上层不影响下层被拾取（两条来源仍都返回）', () => {
    const s = createInitialState();
    const b = tileById(s, 'B')!;
    b.pickLocked = true;
    const a = tileById(s, 'A')!;
    const screen = cellCenterScreen(a.transform, a.cols, a.rows, 4, 2);
    const hits = hitTest(s, screen);
    expect(hits.map((h) => h.tileId).sort()).toEqual(['A', 'B']);
  });

  it('点击标记格能查到该格上的标记', () => {
    const s = createInitialState();
    const found = markersAtCell(s, 'A', 1, 1);
    expect(found.map((m) => m.code)).toContain('A-7F31');
  });
});

describe('交换图层层级不篡改朝向（需求 4）', () => {
  it('交换 A/B 的 zOrder 后，同一源格的屏幕位置与变换快照完全不变', () => {
    const s = createInitialState();
    const a = tileById(s, 'A')!;
    const before = cellCenterScreen(a.transform, a.cols, a.rows, 2, 3);
    const snapshotBefore = { ...a.transform };

    const b = tileById(s, 'B')!;
    const za = a.zOrder;
    a.zOrder = b.zOrder;
    b.zOrder = za;

    const after = cellCenterScreen(a.transform, a.cols, a.rows, 2, 3);
    expect(after).toEqual(before);
    expect(a.transform).toEqual(snapshotBefore);
  });
});

describe('跨边判定与依据（需求 3）', () => {
  it('三种结论均可记录，并输出含源格坐标与点击来源的依据', () => {
    const s = createInitialState();
    const a = tileById(s, 'A')!;
    const screen = cellCenterScreen(a.transform, a.cols, a.rows, 4, 3);
    const hits = hitTest(s, screen);

    const g1 = s.seamGroups[0];
    recordDecision(s, g1.id, 'same', '两侧半枚墨色虽有色差但代码一致，拼接边对齐', hits);
    expect(g1.decision).toBe('same');
    expect(g1.evidence).toContain('X-90AE');
    expect(g1.evidence).toContain('col=4,row=3');
    expect(g1.evidence).toContain('人工依据');
    expect(g1.manualNote).toContain('拼接边对齐');
    expect(g1.reviewedAt).toBeTruthy();

    recordDecision(s, 'G2', 'half-missing', '邻片对应格无读数');
    recordDecision(s, 'G3', 'split', '细标记走向与跨边码不一致');
    expect(s.seamGroups.map((g) => g.decision).sort()).toEqual(['half-missing', 'same', 'split']);
  });

  it('报告只包含源格坐标，不泄漏屏幕坐标', () => {
    const s = createInitialState();
    recordDecision(s, 'G1', 'same', '测试依据');
    const report = buildReport(s);
    expect(report).toContain('"sources"');
    expect(report).toContain('测试依据');
    expect(report).not.toMatch(/screen/i);
    const parsed = JSON.parse(report);
    expect(parsed.seamReview[0].decisionLabel).toBe('确认是一处');
  });
});
