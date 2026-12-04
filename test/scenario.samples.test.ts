import { describe, expect, it } from 'vitest';
import { BOARDS, BOOTHS, FIXED_POINTS } from '../src/scenario';
import {
  evaluateAt,
  evaluateBoard,
  feasibleInterval,
  pointMetrics,
} from '../src/legibility';
import { visibleBoardIntervals } from '../src/visibility';
import { dist, v } from '../src/geometry';

const board = (id: string) => BOARDS.find((b) => b.id === id)!;
const point = (id: string) => FIXED_POINTS.find((p) => p.id === id)!;

/** 沿板密集扫描得到的可行（角度+距离达标，不含遮挡）t 区间，作解析解对照 */
function bruteForceFeasible(observer: { x: number; y: number }, id: string) {
  const b = board(id);
  const N = 4000;
  const ok: boolean[] = [];
  for (let i = 0; i <= N; i++) {
    const m = pointMetrics(observer, b, i / N);
    ok.push(m.angleOk && m.distanceOk);
  }
  const first = ok.findIndex(Boolean);
  const last = ok.map((x, i) => (x ? i : -1)).filter((i) => i >= 0).pop();
  return first < 0 ? null : { lo: first / N, hi: last! / N };
}

describe('规则约定：正面 / 斜视角 / 有效字宽距离', () => {
  it('正前方垂直距离的临界点：c = 200h 时 θ=0 恰好可读', () => {
    const A = board('A'); // h=3，Kh=600
    expect(evaluateBoard(v(0, 599), A, []).readable).toBe(true);
    const over = evaluateBoard(v(0, 601), A, []);
    expect(over.readable).toBe(false);
    expect(over.frontSide).toBe(true); // 正面但超距
  });

  it('背面一律不可读，且不产生任何可读/可见段', () => {
    for (const id of ['P0', 'P1']) {
      const r = evaluateBoard(point(id).pos, board('A'), BOOTHS);
      expect(r.frontSide).toBe(false);
      expect(r.readable).toBe(false);
      expect(r.readableSegments).toEqual([]);
      expect(r.visibleSegments).toEqual([]);
    }
  });

  it('K=200 的距离推论：|s|>c 后单点距离指标先失败（θ 约 45°）', () => {
    const A = board('A');
    const c = 300;
    const inPoint = pointMetrics(v(c - 10, c), A, 0.5);
    const outPoint = pointMetrics(v(c + 10, c), A, 0.5);
    expect(inPoint.distanceOk).toBe(true);
    expect(outPoint.distanceOk).toBe(false);
    expect(outPoint.angleDeg).toBeGreaterThan(45);
    // 板仍有其他位置可读，只是该单点超距
    expect(evaluateBoard(v(c + 10, c), A, []).readable).toBe(true);
  });

  it('60° 斜视角上限可单独生效：大距离系数下角度成为唯一约束', () => {
    const big = { ...board('A'), letterHeight: 100 }; // Kh=20000，距离放开
    const c = 300;
    const sLimit = c * Math.tan(Math.PI / 3); // ≈519.6
    const inside = pointMetrics(v(sLimit - 5, c), big, 0.5);
    const outside = pointMetrics(v(sLimit + 5, c), big, 0.5);
    expect(inside.angleOk).toBe(true);
    expect(inside.distanceOk).toBe(true);
    expect(outside.angleOk).toBe(false);
    expect(outside.distanceOk).toBe(true); // 距离仍达标，否决来自角度规则
    // 可行区间的半宽正是角度边界 sAngle（距离约束此时更宽松）
    const f = feasibleInterval(v(0, c), big)!;
    const halfWidth = ((f.hi - f.lo) / 2) * dist(big.a, big.b);
    expect(halfWidth).toBeCloseTo(sLimit, 1);
  });

  it('解析可行区间与暴力扫描一致（三块板、P2/P3/P4/P5）', () => {
    for (const pid of ['P2', 'P3', 'P4', 'P5']) {
      for (const b of BOARDS) {
        const observer = point(pid).pos;
        const analytic = feasibleInterval(observer, b);
        const brute = bruteForceFeasible(observer, b.id);
        if (analytic === null) {
          expect(brute).toBeNull();
        } else {
          expect(brute).not.toBeNull();
          expect(analytic.lo).toBeCloseTo(brute!.lo, 2);
          expect(analytic.hi).toBeCloseTo(brute!.hi, 2);
        }
      }
    }
  });
});

describe('展台只遮挡一部分展板', () => {
  it('P3 看 A 板：Z1 把板切成左段与右段两段可见区', () => {
    const A = board('A');
    const vis = visibleBoardIntervals(point('P3').pos, A, BOOTHS);
    expect(vis).toHaveLength(2);
    expect(vis[0].lo).toBeCloseTo(0, 9);
    expect(vis[0].hi).toBeCloseTo(0.433, 2);
    expect(vis[1].lo).toBeCloseTo(0.7756, 2);
    expect(vis[1].hi).toBeCloseTo(1, 9);
    const visibleLen = vis.reduce((acc, iv) => acc + (iv.hi - iv.lo), 0) * dist(A.a, A.b);
    expect(visibleLen).toBeGreaterThan(780);
    expect(visibleLen).toBeLessThan(800);
  });

  it('P3 看 A 板：可读段只落在左可见段内（约 330cm），被遮中段不出现', () => {
    const r = evaluateBoard(point('P3').pos, board('A'), BOOTHS);
    expect(r.readable).toBe(true);
    expect(r.readableSegments).toHaveLength(1);
    expect(r.readableSegments[0].lo).toBeCloseTo(0.1585, 2);
    expect(r.readableSegments[0].hi).toBeCloseTo(0.433, 2);
    expect(r.readableLengthCm).toBeGreaterThan(315);
    expect(r.readableLengthCm).toBeLessThan(345);
    // 被展台挡住的中段不得出现在可读结果里
    expect(r.readableSegments[0].hi).toBeLessThan(visGapLowerBound());
  });

  it('移开展台后同一点恢复完整可行区间（约 520cm，单段连通）', () => {
    const withBooth = evaluateBoard(point('P3').pos, board('A'), BOOTHS);
    const noBooth = evaluateBoard(point('P3').pos, board('A'), []);
    expect(noBooth.readableSegments).toHaveLength(1);
    expect(noBooth.readableLengthCm).toBeCloseTo(519.6, 1);
    expect(noBooth.readableLengthCm).toBeGreaterThan(
      withBooth.readableLengthCm * 1.4,
    );
  });

  it('P2 看 A 板：右半被 Z1 挡住，但左端可读段落在可见区内', () => {
    const A = board('A');
    const vis = visibleBoardIntervals(point('P2').pos, A, BOOTHS);
    expect(vis.length).toBeGreaterThanOrEqual(1);
    expect(vis[0].lo).toBeCloseTo(0, 9);
    expect(vis[0].hi).toBeCloseTo(0.5, 2);
    const r = evaluateBoard(point('P2').pos, A, BOOTHS);
    expect(r.readable).toBe(true);
    expect(r.readableSegments[0].hi).toBeLessThan(0.1);
  });
});

function visGapLowerBound(): number {
  return 0.5; // 阴影中段从 t≈0.433 之后开始，任何可读段不得越过 0.5
}

describe('固定观察点小样（期望值可按场景头注释手算）', () => {
  it('P0：A 背面不可读；B 正面但距离 1650 > 最大 800 不可读', () => {
    const snap = evaluateAt(point('P0').pos, BOARDS, BOOTHS);
    const A = snap.results.find((r) => r.boardId === 'A')!;
    const B = snap.results.find((r) => r.boardId === 'B')!;
    expect(A.frontSide).toBe(false);
    expect(A.readable).toBe(false);
    expect(B.frontSide).toBe(true);
    expect(B.readable).toBe(false);
  });

  it('P2：A 正面可读，可读段位于板左端附近（约 50cm）', () => {
    const r = evaluateBoard(point('P2').pos, board('A'), BOOTHS);
    expect(r.frontSide).toBe(true);
    expect(r.readable).toBe(true);
    expect(r.readableSegments[0].lo).toBeCloseTo(0, 2);
    expect(r.readableSegments[0].hi).toBeCloseTo(0.0417, 2);
    expect(r.readableLengthCm).toBeCloseTo(50, 1);
  });

  it('P4：A 与 B 交叠视野内分别独立判定，二者皆可读且长度不同', () => {
    const snap = evaluateAt(point('P4').pos, BOARDS, BOOTHS);
    const A = snap.results.find((r) => r.boardId === 'A')!;
    const B = snap.results.find((r) => r.boardId === 'B')!;
    expect(A.readable).toBe(true);
    expect(B.readable).toBe(true);
    expect(A.readableLengthCm).not.toBeCloseTo(B.readableLengthCm, 1);
    expect(A.readableSegments).toHaveLength(1);
    expect(B.readableSegments).toHaveLength(1);
  });

  it('P5：C 正面但超距不可读；同一观察点 A 仍可读', () => {
    const snap = evaluateAt(point('P5').pos, BOARDS, BOOTHS);
    const C = snap.results.find((r) => r.boardId === 'C')!;
    const A = snap.results.find((r) => r.boardId === 'A')!;
    expect(C.frontSide).toBe(true);
    expect(C.readable).toBe(false);
    expect(A.readable).toBe(true);
  });

  it('C 板：超距点不可读，走近后转为可读', () => {
    const far = evaluateBoard(v(-50, 550), board('C'), BOOTHS); // c=450 > Kh=400
    const near = evaluateBoard(v(-50, 850), board('C'), BOOTHS); // c=150
    expect(far.readable).toBe(false);
    expect(near.readable).toBe(true);
    expect(near.readableLengthCm).toBeGreaterThan(250);
  });
});
