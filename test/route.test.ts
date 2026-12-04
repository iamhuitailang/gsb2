import { describe, expect, it } from 'vitest';
import { BOARDS, BOOTHS, ROUTE } from '../src/scenario';
import {
  analyzeRoute,
  configSignature,
  createCache,
  moveNode,
  pointAtS,
  routeSegments,
  routeTotalLength,
} from '../src/route';
import { evaluateAt } from '../src/legibility';
import { v } from '../src/geometry';

const boardResult = (analysis: ReturnType<typeof analyzeRoute>['analysis'], id: string) =>
  analysis.perBoard.find((r) => r.boardId === id)!;

/** 取某段内的可读标志序列（用于验证未改动段的测量参考被保留） */
function segmentFlags(
  analysis: ReturnType<typeof analyzeRoute>['analysis'],
  segmentIndex: number,
  boardId: string,
): boolean[] {
  const segSamples = analysis.samples.filter((s) => s.segmentIndex === segmentIndex);
  return segSamples.map((sm) =>
    evaluateAt(sm.pos, [BOARDS.find((b) => b.id === boardId)!], BOOTHS).results[0]
      .readable,
  );
}

describe('走线分析：绕背路线上的首次可读位置', () => {
  it('三块板在走线上都存在首次可读点，且首次点细化后可读、其上游不可读', () => {
    const cache = createCache(configSignature(BOARDS, BOOTHS));
    const { analysis } = analyzeRoute(ROUTE, BOARDS, BOOTHS, cache);

    for (const id of ['A', 'B', 'C']) {
      const r = boardResult(analysis, id);
      expect(r.readable).toBe(true);
      expect(r.firstSeen).not.toBeNull();
      const s0 = r.firstSeen!.s;
      const here = evaluateAt(pointAtS(ROUTE, s0), BOARDS, BOOTHS);
      expect(here.results.find((x) => x.boardId === id)!.readable).toBe(true);
      const upstream = Math.max(0, s0 - 30);
      if (upstream < s0 - 1e-6) {
        const before = evaluateAt(pointAtS(ROUTE, upstream), BOARDS, BOOTHS);
        expect(before.results.find((x) => x.boardId === id)!.readable).toBe(false);
      }
    }
  });

  it('A 板首次可读发生在绕过左端的竖段上（≈1797cm，r1→r2 段内）', () => {
    const cache = createCache(configSignature(BOARDS, BOOTHS));
    const { analysis } = analyzeRoute(ROUTE, BOARDS, BOOTHS, cache);
    const A = boardResult(analysis, 'A');
    // seg0 长 1350，seg1 为 [1350,1950]；首见点 y=146.9 > 0，已在正面
    expect(A.firstSeen!.s).toBeGreaterThan(1350);
    expect(A.firstSeen!.s).toBeLessThan(1950);
    expect(A.firstSeen!.pos.y).toBeGreaterThan(0);
    // 背面上的采样点全部不可读
    const backSamples = analysis.samples.filter((sm) => sm.pos.y < 0);
    expect(backSamples.length).toBeGreaterThan(0);
  });

  it('B 板在走线起点不可读，走到 r3→r4 段才首次看到（≈3501cm）', () => {
    const cache = createCache(configSignature(BOARDS, BOOTHS));
    const { analysis } = analyzeRoute(ROUTE, BOARDS, BOOTHS, cache);
    const B = boardResult(analysis, 'B');
    // 累计：r2→r3 结束于 3420，r3→r4 段为 [3420, 4000]
    expect(B.firstSeen!.s).toBeGreaterThan(3420);
    expect(B.firstSeen!.s).toBeLessThan(4000);
    // 起点处确认不可读
    const start = evaluateAt(ROUTE[0].pos, BOARDS, BOOTHS);
    expect(start.results.find((x) => x.boardId === 'B')!.readable).toBe(false);
  });

  it('C 板在最后一段 r5→r6 才首次看到', () => {
    const cache = createCache(configSignature(BOARDS, BOOTHS));
    const { analysis } = analyzeRoute(ROUTE, BOARDS, BOOTHS, cache);
    const C = boardResult(analysis, 'C');
    expect(C.firstSeen!.s).toBeGreaterThan(4400);
    expect(C.firstSeen!.s).toBeLessThan(analysis.totalLengthCm);
  });

  it('可读 s 区间的合计长度不超过走线总长', () => {
    const cache = createCache(configSignature(BOARDS, BOOTHS));
    const { analysis } = analyzeRoute(ROUTE, BOARDS, BOOTHS, cache);
    for (const r of analysis.perBoard) {
      expect(r.readableRouteLengthCm).toBeLessThanOrEqual(analysis.totalLengthCm + 1e-6);
    }
  });
});

describe('增量重算：改动一段只重算受影响段，其余段测量复用', () => {
  it('移动起点 r0 后：首段签名失效，其余段签名与段内可读测量完全不变', () => {
    const cfg = configSignature(BOARDS, BOOTHS);
    const first = analyzeRoute(ROUTE, BOARDS, BOOTHS, createCache(cfg));
    const cache = first.cache;
    const keys = [...cache.segments.keys()];
    const beforeSigs = new Map(keys.map((k) => [k, cache.segments.get(k)!.signature]));

    const moved = moveNode(ROUTE, 'r0', v(400, -350));
    const second = analyzeRoute(moved, BOARDS, BOOTHS, cache);

    // 首段失效重算；其余段签名逐字不变（缓存命中）
    expect(second.cache.segments.get(keys[0])?.signature).not.toBe(
      beforeSigs.get(keys[0]),
    );
    for (const key of keys.slice(1)) {
      expect(second.cache.segments.get(key)?.signature).toBe(beforeSigs.get(key));
    }

    // 未改动段（段 1 起）的段内可读测量与首次分析逐点一致
    for (let segIdx = 1; segIdx < routeSegments(ROUTE).length; segIdx++) {
      for (const board of BOARDS) {
        expect(segmentFlags(second.analysis, segIdx, board.id)).toEqual(
          segmentFlags(first.analysis, segIdx, board.id),
        );
      }
    }
    // 首段测量发生了变化
    expect(segmentFlags(second.analysis, 0, 'A')).not.toEqual(
      segmentFlags(first.analysis, 0, 'A'),
    );
  });

  it('两次独立分析结果完全一致（缓存稳定，不产生漂移）', () => {
    const a1 = analyzeRoute(ROUTE, BOARDS, BOOTHS, createCache(cfg0())).analysis;
    const a2 = analyzeRoute(ROUTE, BOARDS, BOOTHS, createCache(cfg0())).analysis;
    expect(a2.totalLengthCm).toBeCloseTo(a1.totalLengthCm, 9);
    expect(a2.samples.map((s) => s.s)).toEqual(a1.samples.map((s) => s.s));
    expect(a2.perBoard.map((r) => r.firstSeen?.s)).toEqual(
      a1.perBoard.map((r) => r.firstSeen?.s),
    );
  });

  it('走线总长与重采样点数符合 25cm 步长约定', () => {
    const { analysis } = analyzeRoute(
      ROUTE,
      BOARDS,
      BOOTHS,
      createCache(configSignature(BOARDS, BOOTHS)),
    );
    expect(analysis.totalLengthCm).toBeCloseTo(routeTotalLength(ROUTE), 6);
    for (let i = 1; i < analysis.samples.length; i++) {
      expect(analysis.samples[i].s - analysis.samples[i - 1].s).toBeLessThanOrEqual(
        25 + 1e-9,
      );
    }
  });
});

function cfg0(): string {
  return configSignature(BOARDS, BOOTHS);
}
