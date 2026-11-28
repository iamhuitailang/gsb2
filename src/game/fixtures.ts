import { buildDeck, dealHands } from './deck';
import { resolveTrick } from './rules';
import type { Card, GameRecord, Play, TrickRecord } from './types';

/** 测试/演示用牌,允许出现固定牌库里没有的重复牌(如两张红2) */
function c(color: Card['color'], beat: number): Card {
  return { id: `S-${color}${beat}-${Math.random().toString(36).slice(2, 8)}`, color, beat };
}

function play(player: number, card: Card): Play {
  return { player, order: -1, card };
}

/** 补全 order 字段(按数组顺序即出牌先后) */
function withOrders(plays: Play[]): Play[] {
  return plays.map((p, i) => ({ ...p, order: i }));
}

export interface BranchScenario {
  id: string;
  name: string;
  description: string;
  plays: Play[];
}

/**
 * 五个必验分支的固定小牌(三人出牌顺序固定为 玩家1号 → 2号 → 3号)。
 * 两张完全相同的牌只可能出现在合成场景里,用于制造「两对」与「同拍平手」。
 */
export const BRANCH_SCENARIOS: BranchScenario[] = [
  {
    id: 'unique-pair',
    name: '唯一配对',
    description: '红2 / 绿2 拍数相同颜色不同,是唯一候选对;两人各 +1,第三人下圈先出。',
    plays: withOrders([play(0, c('R', 2)), play(1, c('G', 2)), play(2, c('B', 3))]),
  },
  {
    id: 'two-pairs',
    name: '两对择先',
    description: '红2 / 绿2 / 红2:绿2 能和两张红2 分别配对,共两种配法;取出牌顺序最靠前的一对(1号×2号),3号下圈先出。',
    plays: withOrders([play(0, c('R', 2)), play(1, c('G', 2)), play(2, c('R', 2))]),
  },
  {
    id: 'triple',
    name: '三对同时成立',
    description: '红2 / 绿2 / 蓝2 三张同拍且颜色各异,三种配法都成立;本圈不加分,原领出的1号继续先出。',
    plays: withOrders([play(0, c('R', 2)), play(1, c('G', 2)), play(2, c('B', 2))]),
  },
  {
    id: 'no-pair',
    name: '无配(拍数最大者继续)',
    description: '红4 / 绿2 / 蓝1 拍数互不相同,无配;领牌颜色为红色,红色中拍数最大的1号继续先出。',
    plays: withOrders([play(0, c('R', 4)), play(1, c('G', 2)), play(2, c('B', 1))]),
  },
  {
    id: 'no-pair-tie',
    name: '无配平手(同拍先出优先)',
    description: '红3 / 红3 / 蓝1:两张红3 同色不能配对,全场无配;领牌红色中1号、2号拍数相同,先出的1号优先。',
    plays: withOrders([play(0, c('R', 3)), play(1, c('R', 3)), play(2, c('B', 1))]),
  },
];

/** 强制跟色演示:领出红色时的手牌与可出牌判定 */
export const FOLLOW_FIXTURE = {
  leadPlay: { player: 2, order: 0, card: c('R', 2) } as Play,
  handWithLead: [c('R', 1), c('G', 2), c('B', 3)] as Card[],
  handWithoutLead: [c('G', 1), c('G', 4), c('B', 2)] as Card[],
};

function trick(leader: number, plays: Play[]): TrickRecord {
  const ordered = withOrders(plays);
  return {
    trickIndex: -1,
    leader,
    leadColor: ordered[0].card.color,
    plays: ordered,
    result: resolveTrick(ordered),
  };
}

/**
 * 一整局脚本对局(使用固定 12 张牌库的真实发牌):
 *   1号:红1 红4 绿3 蓝2
 *   2号:红2 绿1 绿4 蓝3
 *   3号:红3 绿2 蓝1 蓝4
 * 圈1 1号领红:红1 红2 红3 —— 无配,3号(红3 拍数最大)下圈先出
 * 圈2 3号领绿:绿2 绿3 绿4 —— 无配,2号(绿4)下圈先出
 * 圈3 2号领蓝:蓝3 蓝1 蓝2 —— 无配,2号(蓝3)继续先出
 * 圈4 2号领绿:绿1 蓝4 红4 —— 蓝4/红4 唯一配对,3号与1号各 +1,2号下圈先出(牌尽局终)
 */
export function buildDemoRecord(): GameRecord {
  const deck = buildDeck();
  const hands = dealHands(deck);

  const tricks: TrickRecord[] = [
    trick(0, [play(0, c('R', 1)), play(1, c('R', 2)), play(2, c('R', 3))]),
    trick(2, [play(2, c('G', 2)), play(0, c('G', 3)), play(1, c('G', 4))]),
    trick(1, [play(1, c('B', 3)), play(2, c('B', 1)), play(0, c('B', 2))]),
    trick(1, [play(1, c('G', 1)), play(2, c('B', 4)), play(0, c('R', 4))]),
  ].map((t, i) => ({ ...t, trickIndex: i }));

  return {
    version: 1,
    playerNames: ['玩家1号', '玩家2号', '玩家3号'],
    deck,
    hands,
    tricks,
  };
}
