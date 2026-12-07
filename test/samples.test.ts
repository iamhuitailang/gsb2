import { describe, expect, it } from 'vitest';
import { builtinFragments } from '../src/domain/samples';
import { analyzeSeam, enumerateCandidates } from '../src/domain/seam';
import { createStore } from '../src/domain/store';

describe('内置五张残片数据自检', () => {
  const frags = builtinFragments();
  it('恰好五张，id 唯一', () => {
    expect(frags).toHaveLength(5);
    expect(new Set(frags.map((f) => f.id)).size).toBe(5);
  });

  it('每张残片四条边长度与矩形宽高一致，记号在边长范围内且不落缺口内', () => {
    for (const f of frags) {
      expect(f.edges.N.length).toBe(f.width);
      expect(f.edges.S.length).toBe(f.width);
      expect(f.edges.E.length).toBe(f.height);
      expect(f.edges.W.length).toBe(f.height);
      for (const e of Object.values(f.edges)) {
        for (const m of e.marks) {
          expect(m).toBeGreaterThanOrEqual(0);
          expect(m).toBeLessThan(e.length);
          expect(e.gaps.some((g) => m >= g.from && m < g.to)).toBe(false);
        }
      }
    }
  });

  it('戊的缺口确实存在（边头记号缺失只算未知）', () => {
    const wu = frags.find((f) => f.id === 'wu')!;
    expect(wu.edges.W.gaps).toEqual([{ from: 0, to: 1 }]);
    expect(wu.edges.W.marks.some((m) => m === 0)).toBe(false);
  });
});

describe('固定样例：各自能拼，合起来末端差两格', () => {
  const frags = builtinFragments();
  const byId = Object.fromEntries(frags.map((f) => [f.id, f]));

  it('甲E 与 乙W 在 offset=-1 时记号对齐、无矛盾（单独看着可以拼）', () => {
    const r = analyzeSeam(byId.jia.edges.E, byId.yi.edges.W, 'E', 'W', -1, 0);
    expect(r.alignedCount).toBe(1);
    expect(r.contradictionCount).toBe(0);
    expect(r.hasAlignment).toBe(true);
  });

  it('乙S 与 丙N 在 offset=0 时记号 [0,2] 全对齐、无矛盾（单独看着可以拼）', () => {
    const r = analyzeSeam(byId.yi.edges.S, byId.bing.edges.N, 'S', 'N', 0, 0);
    expect(r.alignedCount).toBe(2);
    expect(r.contradictionCount).toBe(0);
  });

  it('甲E 回接 丙W：当前 offset=-2 无对齐，唯一对齐可行摆法在 offset=0，末端差两格', () => {
    const cands = enumerateCandidates(byId.jia.edges.E, byId.bing.edges.W, 'E', 'W', 0);
    const current = cands.find((c) => c.offset === -2)!;
    expect(current.hasAlignment).toBe(false);
    const viable = cands.filter((c) => c.viable && c.hasAlignment);
    expect(viable.map((c) => c.offset)).toEqual([0]);
    expect(Math.abs(viable[0].offset - (-2))).toBe(2);
  });
});

describe('store 固定样例编排', () => {
  it('载入样例后两条接缝已确认，回接试接阻断并报出两格残差与已有路径', () => {
    const store = createStore();
    store.loadPreset();
    const s = store.getState();
    expect(s.seams).toHaveLength(2);
    expect(s.trial).not.toBeNull();
    expect(s.trial!.sameGroup).toBe(true);
    expect(s.trial!.rotationMatches).toBe(true);
    expect(Math.abs(s.trial!.actualOffset)).toBe(2);
    expect(s.trial!.path?.fragments).toEqual(['jia', 'yi', 'bing']);
    store.confirmSeam();
    const blocked = store.getState();
    expect(blocked.seams).toHaveLength(2); // 没有新增
    expect(blocked.notice).toContain('2 格');
    expect(blocked.notice).toContain('路径');
  });

  it('拆掉造成冲突的一条接缝后，另一条确认边不动，且两片不再同组', () => {
    const store = createStore();
    store.loadPreset();
    store.removeSeam('seam-1');
    const s = store.getState();
    expect(s.seams).toHaveLength(1);
    expect(s.seams[0].id).toBe('seam-2');
    // 乙丙仍相连
    store.startTrial('yi', 'bing', 'S', 'N');
    expect(store.getState().trial!.sameGroup).toBe(true);
    // 甲已独立
    store.startTrial('jia', 'yi', 'E', 'W');
    expect(store.getState().trial!.sameGroup).toBe(false);
  });

  it('有间距矛盾的接缝不能确认', () => {
    const store = createStore();
    store.startTrial('jia', 'wu', 'E', 'W');
    store.confirmSeam();
    expect(store.getState().seams).toHaveLength(0);
  });

  it('已确认整体中的残片不能单独旋转', () => {
    const store = createStore();
    store.loadPreset();
    const before = store.getState().fragments.find((f) => f.spec.id === 'yi')!.pose.rotation;
    store.rotate('yi', 1);
    const after = store.getState().fragments.find((f) => f.spec.id === 'yi')!.pose.rotation;
    expect(after).toBe(before);
  });
});

describe('重复记号多摆法（丁E ↔ 戊W）', () => {
  it('offset=0 与 offset=2 都是无矛盾且有对齐的摆法，两个摆法都保留可查看', () => {
    const frags = builtinFragments();
    const ding = frags.find((f) => f.id === 'ding')!;
    const wu = frags.find((f) => f.id === 'wu')!;
    const cands = enumerateCandidates(ding.edges.E, wu.edges.W, 'E', 'W', 0);
    const viableOffsets = cands.filter((c) => c.viable && c.hasAlignment).map((c) => c.offset);
    expect(viableOffsets).toContain(0);
    expect(viableOffsets).toContain(2);
  });

  it('戊边头缺口处的记号缺失只算未知，不会被当成对齐', () => {
    const frags = builtinFragments();
    const ding = frags.find((f) => f.id === 'ding')!;
    const wu = frags.find((f) => f.id === 'wu')!;
    const r = analyzeSeam(ding.edges.E, wu.edges.W, 'E', 'W', -1, 0);
    const point = r.points.find((p) => p.s === -1);
    if (point) expect(point.verdict).not.toBe('aligned');
  });
});
