/**
 * 合拍牌核心类型
 *
 * 一张牌 = 颜色 + 拍数。一次「圈(trick)」三人各出一张,
 * 按规则决定本圈得分与下一圈的领出者。
 */

export type CardColor = 'R' | 'G' | 'B';

export interface Card {
  id: string;
  color: CardColor;
  /** 拍数 */
  beat: number;
}

/** 一次出牌:谁在第几个位置出了哪张牌 */
export interface Play {
  player: number;
  /** 出牌先后顺序,0 = 领出,1/2 = 跟牌 */
  order: number;
  card: Card;
}

/** 满足「拍数相同且颜色不同」的一对候选 */
export interface PairCandidate {
  beat: number;
  /** 按出牌先后排序的两个玩家 */
  players: [number, number];
  /** 对应两张牌 */
  cards: [Card, Card];
  /** 这一对在出牌序列中的位置(两者 order 之和越小越靠前) */
  rank: number;
}

export type ResolveKind =
  | 'unique-pair' // 只有一种配法:配对两人各 +1,第三人下圈先出
  | 'two-pairs' // 有两种配法:取最靠前的一对
  | 'triple' // 三种配法都成立(三张同拍且颜色各异):不加分,原领出者继续
  | 'no-pair'; // 找不到可配的两张:领牌颜色中拍数最大者继续

/** 给浏览器逐手展示用的解释条目 */
export interface ExplainStep {
  title: string;
  detail: string;
}

export interface ResolveResult {
  kind: ResolveKind;
  /** 本圈得分变化:player -> 增加的分数 */
  scores: Record<number, number>;
  /** 下一圈先出的玩家 */
  nextLeader: number;
  /** 所有满足条件的候选对(用于展示为什么选/不选) */
  candidates: PairCandidate[];
  /** 实际生效的一对;triple / no-pair 时为 null */
  selectedPair: PairCandidate | null;
  /** 逐行原因说明 */
  reasons: ExplainStep[];
}

/** 一圈完整记录(可序列化,用于复盘) */
export interface TrickRecord {
  trickIndex: number;
  leader: number;
  leadColor: CardColor;
  plays: Play[];
  result: ResolveResult;
}

/** 一整局记录:固定发牌 + 每圈出牌,复盘时据此重走 */
export interface GameRecord {
  version: 1;
  playerNames: [string, string, string];
  deck: Card[];
  hands: [Card[], Card[], Card[]];
  tricks: TrickRecord[];
}
