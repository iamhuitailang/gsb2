import { describe, expect, it } from 'vitest';
import { analyzeSeam, enumerateCandidates, FragmentGroups, seamPath } from '../src/domain/seam';
import type { ConfirmedSeam, EdgeSpec } from '../src/domain/types';

function e(length: number, marks: number[], gaps: { from: number; to: number }[] = []): EdgeSpec {
  return { length, marks: [...marks].sort((a, b) => a - b), gaps };
}

describe('analyzeSeam 逐点判定', () => {
  it('记号对记号 = 对齐', () => {
    const a = e(4, [0, 2]);
    const b = e(3, [0, 2]);
    const r = analyzeSeam(a, b, 'E', 'W', 0, 0);
    expect(r.alignedCount).toBe(2);
    expect(r.contradictionCount).toBe(0);
    expect(r.unknownCount).toBe(0);
    expect(r.viable).toBe(true);
    expect(r.hasAlignment).toBe(true);
  });

  it('一边有记号、另一边是看得清的空白 = 间距矛盾', () => {
    const a = e(4, [1]);
    const b = e(4, []);
    const r = analyzeSeam(a, b, 'E', 'W', 0, 0);
    expect(r.contradictionCount).toBe(1);
    expect(r.viable).toBe(false);
  });

  it('对着缺口 = 未知，不能算矛盾也不能算对上', () => {
    const a = e(4, [1]);
    const b = e(4, [], [{ from: 1, to: 2 }]);
    const r = analyzeSeam(a, b, 'E', 'W', 0, 0);
    expect(r.alignedCount).toBe(0);
    expect(r.contradictionCount).toBe(0);
    expect(r.unknownCount).toBe(1);
    expect(r.viable).toBe(true);
    expect(r.hasAlignment).toBe(false);
  });

  it('记号落在另一片界外 = 未知（未覆盖），并统计未覆盖格数', () => {
    const a = e(5, [0, 4]);
    const b = e(3, [0]);
    // B 边头 offset=4：B 覆盖接缝坐标 4..7，与 A 只在坐标 4 重叠
    const r = analyzeSeam(a, b, 'E', 'W', 4, 0);
    const at0 = r.points.find((p) => p.s === 0)!;
    const at4 = r.points.find((p) => p.s === 4)!;
    expect(at0.verdict).toBe('unknown');
    expect(at4.verdict).toBe('aligned');
    expect(r.uncoveredA).toBe(4);
    expect(r.uncoveredB).toBe(2);
  });

  it('错位后两个记号重新对上 = 对齐', () => {
    const a = e(5, [2]);
    const b = e(3, [0]);
    const r = analyzeSeam(a, b, 'E', 'W', 2, 0);
    expect(r.points.find((p) => p.s === 2)!.verdict).toBe('aligned');
    expect(r.viable).toBe(true);
  });
});

describe('enumerateCandidates 候选摆法', () => {
  it('枚举出全部有重叠的整数错位，且可接摆法排在前面', () => {
    const a = e(4, [1, 3]);
    const b = e(4, [1, 3], [{ from: 0, to: 1 }]);
    const cands = enumerateCandidates(a, b, 'E', 'W', 0);
    expect(cands.length).toBe(7); // 等长 4：offset -3..3
    expect(cands[0].viable).toBe(true);
    expect(cands[0].hasAlignment).toBe(true);
  });

  it('重复记号在两个错位上都可接，两个摆法都保留', () => {
    const a = e(4, [1, 3]);
    const b = e(4, [1, 3], [{ from: 0, to: 1 }]);
    const viable = enumerateCandidates(a, b, 'E', 'W', 0).filter((c) => c.viable && c.hasAlignment);
    const offsets = viable.map((c) => c.offset).sort((x, y) => x - y);
    expect(offsets).toContain(0);
    expect(offsets).toContain(2);
    expect(offsets.length).toBeGreaterThanOrEqual(2);
  });

  it('全是未知（无任何对齐）的摆法标记为无对齐，不能当作成功拼接', () => {
    const a = e(4, [0]);
    const b = e(4, [3]);
    // offset=1：A@0 对 B 界外（未知），B@3 -> 坐标4 对 A 界外（未知）
    const r = analyzeSeam(a, b, 'E', 'W', 1, 0);
    expect(r.alignedCount).toBe(0);
    expect(r.contradictionCount).toBe(0);
    expect(r.hasAlignment).toBe(false);
  });
});

describe('FragmentGroups 与接缝路径', () => {
  const seams: ConfirmedSeam[] = [
    { id: 's1', fragmentA: 'jia', fragmentB: 'yi', sideA: 'E', sideB: 'W', offset: 4, rotationB: 0, alignedCount: 2 },
    { id: 's2', fragmentA: 'yi', fragmentB: 'bing', sideA: 'S', sideB: 'N', offset: 0, rotationB: 0, alignedCount: 2 },
  ];
  const frags = ['jia', 'yi', 'bing', 'ding', 'wu'].map((id) => ({
    id,
    label: id,
    width: 1,
    height: 1,
    edges: {},
  })) as never[];

  it('确认接缝后三片同组，其余片独立', () => {
    const g = FragmentGroups.fromSeams(frags as never, seams);
    expect(g.sameGroup('jia', 'bing')).toBe(true);
    expect(g.sameGroup('jia', 'ding')).toBe(false);
  });

  it('能点出两片之间已有的接缝路径', () => {
    const p = seamPath(seams, 'jia', 'bing')!;
    expect(p.fragments).toEqual(['jia', 'yi', 'bing']);
    expect(p.seams.map((s) => s.id)).toEqual(['s1', 's2']);
  });

  it('拆掉一条接缝后路径断开，另一条保留', () => {
    const kept = seams.filter((s) => s.id !== 's1');
    const g = FragmentGroups.fromSeams(frags as never, kept);
    expect(g.sameGroup('jia', 'yi')).toBe(false);
    expect(g.sameGroup('yi', 'bing')).toBe(true);
    expect(seamPath(kept, 'jia', 'bing')).toBeUndefined();
  });
});
