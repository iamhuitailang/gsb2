import type { Card, CardColor } from './types';

/**
 * 固定小牌:三种颜色 × 拍数 1..4,共 12 张,三人各发 4 张。
 * 每局牌库完全确定,方便逐手核对与复盘。
 */
export const COLORS: CardColor[] = ['R', 'G', 'B'];
export const MAX_BEAT = 4;
export const HAND_SIZE = 4;

export const COLOR_NAME: Record<CardColor, string> = {
  R: '红',
  G: '绿',
  B: '蓝',
};

export const COLOR_CSS: Record<CardColor, string> = {
  R: 'var(--c-red)',
  G: 'var(--c-green)',
  B: 'var(--c-blue)',
};

let seq = 0;

/** 测试/场景演示里需要构造牌库之外的牌时使用,id 带前缀避免与固定牌冲突 */
export function makeCard(color: CardColor, beat: number, synthetic = false): Card {
  seq += 1;
  return {
    id: `${synthetic ? 'S' : 'C'}-${color}${beat}-${seq}`,
    color,
    beat,
  };
}

export function buildDeck(): Card[] {
  const deck: Card[] = [];
  for (const color of COLORS) {
    for (let beat = 1; beat <= MAX_BEAT; beat += 1) {
      deck.push(makeCard(color, beat));
    }
  }
  return deck;
}

export function cardLabel(card: Card): string {
  return `${COLOR_NAME[card.color]}${card.beat}`;
}

/**
 * 固定顺序发牌:轮着一人一张,结果完全确定。
 * 固定小牌下三人各拿到每色 1..4 中的一张(每人四张三色都有)。
 */
export function dealHands(deck: Card[]): [Card[], Card[], Card[]] {
  const hands: [Card[], Card[], Card[]] = [[], [], []];
  deck.forEach((card, i) => {
    hands[i % 3].push(card);
  });
  return hands;
}
