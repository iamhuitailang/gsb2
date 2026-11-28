import { describe, expect, it } from 'vitest';
import { dealHands, buildDeck, makeCard } from './deck';
import {
  findCandidates,
  illegalReason,
  isLegalPlay,
  legalCards,
  resolveTrick,
} from './rules';
import { BRANCH_SCENARIOS, FOLLOW_FIXTURE } from './fixtures';
import type { Card, Play } from './types';

function card(color: Card['color'], beat: number): Card {
  return makeCard(color, beat, true);
}

function plays(triple: Array<[number, Card]>): Play[] {
  return triple.map(([player, c], order) => ({ player, order, card: c }));
}

describe('固定牌库与发牌', () => {
  it('12 张牌三色各 4 拍,三人各 4 张且三色齐全', () => {
    const deck = buildDeck();
    expect(deck).toHaveLength(12);
    const hands = dealHands(deck);
    hands.forEach((h) => {
      expect(h).toHaveLength(4);
      expect(new Set(h.map((c) => c.color)).size).toBe(3);
    });
  });
});

describe('强制跟色', () => {
  it('手里有领牌颜色时只能出该颜色', () => {
    const { leadPlay, handWithLead } = FOLLOW_FIXTURE;
    const legal = legalCards(handWithLead, [leadPlay]);
    expect(legal.map((c) => c.color)).toEqual(['R']);
    expect(isLegalPlay(handWithLead, [leadPlay], handWithLead[0])).toBe(true);
    const green = handWithLead.find((c) => c.color === 'G')!;
    expect(isLegalPlay(handWithLead, [leadPlay], green)).toBe(false);
    expect(illegalReason(handWithLead, [leadPlay], green)).toContain('必须跟');
  });

  it('手里没有领牌颜色时可以任选', () => {
    const { leadPlay, handWithoutLead } = FOLLOW_FIXTURE;
    expect(legalCards(handWithoutLead, [leadPlay])).toHaveLength(3);
    expect(illegalReason(handWithoutLead, [leadPlay], handWithoutLead[0])).toBeNull();
  });

  it('领出者不受跟色限制', () => {
    const hand = [card('R', 1), card('G', 2)];
    expect(legalCards(hand, [])).toHaveLength(2);
  });
});

describe('配对候选', () => {
  it('同拍异色才算候选,同色或异拍都排除', () => {
    const ps = plays([
      [0, card('R', 2)],
      [1, card('R', 2)],
      [2, card('G', 2)],
    ]);
    const candidates = findCandidates(ps);
    expect(candidates).toHaveLength(2);
    // 排序最靠前的一对是 order 0 与 order 2
    expect(candidates[0].players).toEqual([0, 2]);
    expect(candidates[1].players).toEqual([1, 2]);
  });
});

describe('五分支结算', () => {
  it('唯一配对:两人各 +1,第三人下圈先出', () => {
    const scenario = BRANCH_SCENARIOS.find((s) => s.id === 'unique-pair')!;
    const r = resolveTrick(scenario.plays);
    expect(r.kind).toBe('unique-pair');
    expect(r.scores).toEqual({ 0: 1, 1: 1 });
    expect(r.nextLeader).toBe(2);
    expect(r.candidates).toHaveLength(1);
  });

  it('两对择先:取按出牌先后最靠前的一对', () => {
    const scenario = BRANCH_SCENARIOS.find((s) => s.id === 'two-pairs')!;
    const r = resolveTrick(scenario.plays);
    expect(r.kind).toBe('two-pairs');
    expect(r.candidates).toHaveLength(2);
    expect(r.selectedPair!.players).toEqual([0, 1]);
    expect(r.scores).toEqual({ 0: 1, 1: 1 });
    expect(r.nextLeader).toBe(2);
  });

  it('三对同时成立:不加分,原领出者继续', () => {
    const scenario = BRANCH_SCENARIOS.find((s) => s.id === 'triple')!;
    const r = resolveTrick(scenario.plays);
    expect(r.kind).toBe('triple');
    expect(r.scores).toEqual({});
    expect(r.nextLeader).toBe(0);
    expect(r.selectedPair).toBeNull();
  });

  it('无配:领牌颜色中拍数最大者继续', () => {
    const scenario = BRANCH_SCENARIOS.find((s) => s.id === 'no-pair')!;
    const r = resolveTrick(scenario.plays);
    expect(r.kind).toBe('no-pair');
    expect(r.scores).toEqual({});
    expect(r.nextLeader).toBe(0);
    expect(r.reasons.at(-1)?.detail).toContain('拍数最大');
  });

  it('无配平手:拍数相同先出者优先', () => {
    const scenario = BRANCH_SCENARIOS.find((s) => s.id === 'no-pair-tie')!;
    const r = resolveTrick(scenario.plays);
    expect(r.kind).toBe('no-pair');
    expect(r.nextLeader).toBe(0);
    expect(r.reasons.at(-1)?.detail).toContain('先出');
  });

  it('每个分支都带逐手原因说明', () => {
    for (const scenario of BRANCH_SCENARIOS) {
      const r = resolveTrick(scenario.plays);
      expect(r.reasons.length).toBeGreaterThanOrEqual(4);
      expect(r.reasons.every((s) => s.title && s.detail)).toBe(true);
    }
  });
});
