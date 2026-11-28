import { describe, expect, it } from 'vitest';
import {
  beginTurn,
  confirmPlay,
  continueAfterReveal,
  createGame,
  exportRecord,
} from './engine';
import { replayRecord } from './replay';
import { buildDemoRecord } from './fixtures';
import type { Card } from './types';

function findCard(hand: Card[], color: Card['color'], beat: number): Card {
  return hand.find((c) => c.color === color && c.beat === beat)!;
}

describe('对局状态机:误触与重复确认不耗牌', () => {
  it('交接屏未确认前不能出牌', () => {
    const s0 = createGame();
    const card = s0.hands[0][0];
    const r = confirmPlay(s0, 0, card.id);
    expect(r.accepted).toBe(false);
    expect(r.state.hands[0]).toHaveLength(4);
    expect(s0.hands[0]).toHaveLength(4);
  });

  it('强制跟色失败不消耗牌,原状态保留并给出原因', () => {
    let s = beginTurn(createGame()).state;
    // 1号领出红1
    const lead = findCard(s.hands[0], 'R', 1);
    s = confirmPlay(s, 0, lead.id).state;
    expect(s.phase).toBe('handoff');
    // 轮到2号,其手牌含红色(红2),试图出绿1 → 拒绝
    s = beginTurn(s).state;
    const illegal = findCard(s.hands[1], 'G', 1);
    const rejected = confirmPlay(s, 1, illegal.id);
    expect(rejected.accepted).toBe(false);
    expect(rejected.state.hands[1]).toHaveLength(4);
    expect(rejected.state.notice).toContain('必须跟');
    // 同一张非法牌再点一次,仍然不消耗
    const again = confirmPlay(rejected.state, 1, illegal.id);
    expect(again.accepted).toBe(false);
    expect(again.state.hands[1]).toHaveLength(4);
    // 出合法的红2 后手牌才减一
    const legal = findCard(s.hands[1], 'R', 2);
    const ok = confirmPlay(s, 1, legal.id);
    expect(ok.accepted).toBe(true);
    expect(ok.state.hands[1]).toHaveLength(3);
  });

  it('不是当前玩家出牌会被拒绝', () => {
    let s = beginTurn(createGame()).state;
    const r = confirmPlay(s, 1, s.hands[1][0].id);
    expect(r.accepted).toBe(false);
    expect(r.state.hands[1]).toHaveLength(4);
  });

  it('一张牌出过之后不能再出(重复确认不二次扣牌)', () => {
    let s = beginTurn(createGame()).state;
    const card = s.hands[0][0];
    s = confirmPlay(s, 0, card.id).state;
    // 此刻已进入交接环节,对同一动作再派发一次
    const repeat = confirmPlay(s, 0, card.id);
    expect(repeat.accepted).toBe(false);
    expect(s.hands[0]).toHaveLength(3);
  });

  it('完整打完一圈后进入亮牌环节,继续后进入下一圈交接', () => {
    let s = beginTurn(createGame()).state;
    const p0 = findCard(s.hands[0], 'R', 1);
    s = confirmPlay(s, 0, p0.id).state;
    s = beginTurn(s).state;
    const p1 = findCard(s.hands[1], 'R', 2);
    s = confirmPlay(s, 1, p1.id).state;
    s = beginTurn(s).state;
    const p2 = findCard(s.hands[2], 'R', 3);
    s = confirmPlay(s, 2, p2.id).state;
    expect(s.phase).toBe('reveal');
    expect(s.tricks).toHaveLength(1);
    expect(s.lastResult?.nextLeader).toBe(2);
    const next = continueAfterReveal(s).state;
    expect(next.phase).toBe('handoff');
    expect(next.leader).toBe(2);
    expect(next.currentTrick).toHaveLength(0);
  });

  it('打满四圈牌尽局终', () => {
    let s = createGame();
    // 按 demo 记录的出牌序列驱动真实状态机
    const sequence: Array<[number, [Card['color'], number]]> = [
      [0, ['R', 1]],
      [1, ['R', 2]],
      [2, ['R', 3]],
      [2, ['G', 2]],
      [0, ['G', 3]],
      [1, ['G', 4]],
      [1, ['B', 3]],
      [2, ['B', 1]],
      [0, ['B', 2]],
      [1, ['G', 1]],
      [2, ['B', 4]],
      [0, ['R', 4]],
    ];
    for (const [player, [color, beat]] of sequence) {
      s = beginTurn(s).state;
      const card = findCard(s.hands[player], color, beat);
      const r = confirmPlay(s, player, card.id);
      expect(r.accepted).toBe(true);
      s = r.state;
      if (s.phase === 'reveal') {
        s = continueAfterReveal(s).state;
      }
    }
    expect(s.phase).toBe('finished');
    expect(s.hands.every((h) => h.length === 0)).toBe(true);
    expect(s.scores).toEqual([1, 0, 1]);
    expect(s.tricks.map((t) => t.leader)).toEqual([0, 2, 1, 1]);
  });
});

describe('从出牌记录复盘', () => {
  it('demo 局重放:每手分数与领牌人与原局逐圈一致', () => {
    const record = buildDemoRecord();
    const report = replayRecord(record);
    expect(report.totalTricks).toBe(4);
    expect(report.allConsistent).toBe(true);
    expect(report.recomputedScores).toEqual([1, 0, 1]);
    expect(report.tricks.map((t) => t.recomputed.nextLeader)).toEqual([2, 1, 1, 1]);
  });

  it('实时对局导出的记录复盘结果同样一致', () => {
    let s = createGame();
    const sequence: Array<[number, [Card['color'], number]]> = [
      [0, ['R', 1]],
      [1, ['R', 2]],
      [2, ['R', 3]],
      [2, ['G', 2]],
      [0, ['G', 3]],
      [1, ['G', 4]],
      [1, ['B', 3]],
      [2, ['B', 1]],
      [0, ['B', 2]],
      [1, ['G', 1]],
      [2, ['B', 4]],
      [0, ['R', 4]],
    ];
    for (const [player, [color, beat]] of sequence) {
      s = beginTurn(s).state;
      s = confirmPlay(s, player, findCard(s.hands[player], color, beat).id).state;
      if (s.phase === 'reveal') {
        s = continueAfterReveal(s).state;
      }
    }
    const report = replayRecord(exportRecord(s));
    expect(report.allConsistent).toBe(true);
    expect(report.recomputedScores).toEqual([1, 0, 1]);
  });
});
