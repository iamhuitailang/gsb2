import { COLOR_NAME, cardLabel } from './deck';
import type {
  Card,
  ExplainStep,
  PairCandidate,
  Play,
  ResolveResult,
} from './types';

/** 玩家展示名(规则层不依赖 UI 取名,统一用「玩家N号」) */
export function playerTitle(player: number): string {
  return `玩家${player + 1}号`;
}

/**
 * 当前可合法出的牌:
 * - 领出者(本圈还没人出牌):手里任意一张
 * - 跟牌者:手里有领牌颜色时必须跟色;没有时才允许任选
 */
export function legalCards(hand: Card[], plays: Play[]): Card[] {
  if (plays.length === 0) {
    return [...hand];
  }
  const leadColor = plays[0].card.color;
  const following = hand.filter((c) => c.color === leadColor);
  return following.length > 0 ? following : [...hand];
}

export function isLegalPlay(hand: Card[], plays: Play[], card: Card): boolean {
  return legalCards(hand, plays).some((c) => c.id === card.id);
}

/** 不合法原因,UI 在手滑点错时直接提示;合法返回 null */
export function illegalReason(hand: Card[], plays: Play[], card: Card): string | null {
  if (!hand.some((c) => c.id === card.id)) {
    return '这张牌不在你的手里';
  }
  if (plays.length === 0) {
    return null;
  }
  const leadColor = plays[0].card.color;
  const hasLeadColor = hand.some((c) => c.color === leadColor);
  if (hasLeadColor && card.color !== leadColor) {
    return `必须跟领牌颜色(${COLOR_NAME[leadColor]}色),你手里还有${COLOR_NAME[leadColor]}色牌`;
  }
  return null;
}

/** 枚举三张牌中所有「拍数相同且颜色不同」的候选对,按出牌先后排序 */
export function findCandidates(plays: Play[]): PairCandidate[] {
  const candidates: PairCandidate[] = [];
  for (let i = 0; i < plays.length; i += 1) {
    for (let j = i + 1; j < plays.length; j += 1) {
      const a = plays[i];
      const b = plays[j];
      const sameBeat = a.card.beat === b.card.beat;
      const diffColor = a.card.color !== b.card.color;
      if (sameBeat && diffColor) {
        candidates.push({
          beat: a.card.beat,
          players: [a.player, b.player],
          cards: [a.card, b.card],
          rank: a.order + b.order,
        });
      }
    }
  }
  return candidates.sort((x, y) => x.rank - y.rank);
}

function pairLine(pair: PairCandidate): string {
  return `${playerTitle(pair.players[0])}(${cardLabel(pair.cards[0])}) 与 ${playerTitle(
    pair.players[1],
  )}(${cardLabel(pair.cards[1])})`;
}

/**
 * 结算一圈。plays 必须按出牌先后排列、长度为 3。
 * 纯函数:同样的输入永远得到同样的结果,复盘与实时对局共用这一份逻辑。
 */
export function resolveTrick(plays: Play[]): ResolveResult {
  if (plays.length !== 3) {
    throw new Error(`resolveTrick 需要三张出牌,收到 ${plays.length} 张`);
  }
  const leader = plays[0].player;
  const leadColor = plays[0].card.color;
  const reasons: ExplainStep[] = [];

  reasons.push({
    title: '领出',
    detail: `${playerTitle(leader)} 领出 ${cardLabel(plays[0].card)},本圈领牌颜色为${COLOR_NAME[leadColor]}色`,
  });

  // 逐对检查三个两两组合,把「为什么配得上/配不上」都讲清楚
  for (let i = 0; i < plays.length; i += 1) {
    for (let j = i + 1; j < plays.length; j += 1) {
      const a = plays[i];
      const b = plays[j];
      let detail: string;
      if (a.card.beat !== b.card.beat) {
        detail = `拍数不同(${a.card.beat} ≠ ${b.card.beat}),不配`;
      } else if (a.card.color === b.card.color) {
        detail = `拍数相同但颜色也相同(都是${COLOR_NAME[a.card.color]}色),不配`;
      } else {
        detail = `拍数相同(都是 ${a.card.beat})且颜色不同(${COLOR_NAME[a.card.color]}色/${
          COLOR_NAME[b.card.color]
        }色),构成候选对`;
      }
      reasons.push({
        title: `比对 ${playerTitle(a.player)} × ${playerTitle(b.player)}`,
        detail,
      });
    }
  }

  const candidates = findCandidates(plays);
  const scores: Record<number, number> = {};
  let nextLeader: number;
  let kind: ResolveResult['kind'];
  let selectedPair: PairCandidate | null = null;

  if (candidates.length === 3) {
    // 三种配法都成立 → 只可能是三张同拍且颜色各异
    kind = 'triple';
    nextLeader = leader;
    reasons.push({
      title: '三对同时成立',
      detail: `三张牌拍数都是 ${candidates[0].beat} 且颜色各异,三种配法同时成立,本圈不加分;原领出者 ${playerTitle(
        leader,
      )} 继续先出`,
    });
  } else if (candidates.length >= 1) {
    kind = candidates.length === 1 ? 'unique-pair' : 'two-pairs';
    selectedPair = candidates[0];
    const [p1, p2] = selectedPair.players;
    scores[p1] = 1;
    scores[p2] = 1;
    nextLeader = plays.find((p) => p.player !== p1 && p.player !== p2)!.player;
    if (kind === 'two-pairs') {
      reasons.push({
        title: '两对择先',
        detail: `存在两种配法,按出牌先后取排序最靠前的一对:${pairLine(
          selectedPair,
        )};另一对(${pairLine(candidates[1])})不生效`,
      });
    } else {
      reasons.push({
        title: '唯一配对',
        detail: `只有一种配法:${pairLine(selectedPair)}`,
      });
    }
    reasons.push({
      title: '得分与交接',
      detail: `${playerTitle(p1)}、${playerTitle(p2)} 各加 1 分;第三人 ${playerTitle(
        nextLeader,
      )} 下圈先出`,
    });
  } else {
    // 无配:领牌颜色中拍数最大者;拍数相同先出者优先
    kind = 'no-pair';
    const suited = plays
      .filter((p) => p.card.color === leadColor)
      .sort((a, b) => {
        if (b.card.beat !== a.card.beat) {
          return b.card.beat - a.card.beat;
        }
        return a.order - b.order;
      });
    const winner = suited[0];
    nextLeader = winner.player;
    const tied = suited.filter((p) => p.card.beat === winner.card.beat);
    reasons.push({
      title: '无配平手',
      detail:
        tied.length > 1
          ? `没有可配的两张;领牌颜色(${COLOR_NAME[leadColor]}色)中 ${tied
              .map((p) => playerTitle(p.player))
              .join('、')} 拍数同为 ${winner.card.beat},按出牌先后由先出的 ${playerTitle(
              winner.player,
            )} 继续先出`
          : `没有可配的两张;领牌颜色(${COLOR_NAME[leadColor]}色)中拍数最大的是 ${playerTitle(
              winner.player,
            )} 的 ${cardLabel(winner.card)},由其下圈先出`,
    });
  }

  return { kind, scores, nextLeader, candidates, selectedPair, reasons };
}
