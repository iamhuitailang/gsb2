import { buildDeck, dealHands } from './deck';
import { illegalReason, isLegalPlay, resolveTrick } from './rules';
import type { Card, GameRecord, Play, ResolveResult, TrickRecord } from './types';

export type Phase = 'handoff' | 'turn' | 'reveal' | 'finished';

export interface GameState {
  playerNames: [string, string, string];
  /** 剩余手牌 */
  hands: [Card[], Card[], Card[]];
  /** 累计总分 */
  scores: [number, number, number];
  /** 当前圈领出者 */
  leader: number;
  /** 当前圈按先后已出的牌 */
  currentTrick: Play[];
  phase: Phase;
  /** turn / handoff 阶段当前轮到的玩家;reveal 阶段保留为最后出牌者 */
  activePlayer: number;
  /** 已完成的圈 */
  tricks: TrickRecord[];
  /** 最近一次结算结果,reveal 阶段展示原因用 */
  lastResult: ResolveResult | null;
  /** 最近一次非法操作提示(不会改变任何状态、不消耗牌) */
  notice: string | null;
}

export interface ActionResult {
  state: GameState;
  /** 动作是否被接受;被拒绝时 state 为原状态,notice 写明原因 */
  accepted: boolean;
}

const PLAYER_NAMES: [string, string, string] = ['玩家1号', '玩家2号', '玩家3号'];

export function createGame(): GameState {
  const deck = buildDeck();
  const hands = dealHands(deck);
  const leader = 0;
  return {
    playerNames: PLAYER_NAMES,
    hands,
    scores: [0, 0, 0],
    leader,
    currentTrick: [],
    phase: 'handoff',
    activePlayer: leader,
    tricks: [],
    lastResult: null,
    notice: null,
  };
}

function clone(state: GameState): GameState {
  return {
    ...state,
    playerNames: [...state.playerNames] as [string, string, string],
    hands: [state.hands[0].map((c) => ({ ...c })), state.hands[1].map((c) => ({ ...c })), state.hands[2].map((c) => ({ ...c }))],
    scores: [...state.scores] as [number, number, number],
    currentTrick: state.currentTrick.map((p) => ({ ...p, card: { ...p.card } })),
    tricks: state.tricks.map((t) => ({ ...t, plays: [...t.plays], result: t.result })),
    lastResult: state.lastResult,
    notice: null,
  };
}

function reject(state: GameState, notice: string): ActionResult {
  return { state: { ...state, notice }, accepted: false };
}

/** 交接屏点「我已就座,查看我的手牌」→ 进入该玩家的出牌屏 */
export function beginTurn(state: GameState): ActionResult {
  if (state.phase !== 'handoff') {
    return reject(state, '当前不在交接环节');
  }
  const next = clone(state);
  next.phase = 'turn';
  return { state: next, accepted: true };
}

/**
 * 出牌。合法性由规则引擎判定:
 * 不合法 / 阶段不对 / 牌不在手里 → 原样返回并带提示,牌不会被消耗;
 * 同一动作重复派发也不会重复扣牌(阶段一旦推进即拒绝)。
 */
export function confirmPlay(state: GameState, player: number, cardId: string): ActionResult {
  if (state.phase !== 'turn') {
    return reject(state, '现在不是出牌环节');
  }
  if (player !== state.activePlayer) {
    return reject(state, `还没轮到${state.playerNames[player]}`);
  }
  const hand = state.hands[player];
  const card = hand.find((c) => c.id === cardId);
  if (!card) {
    return reject(state, '这张牌不在你的手里(可能已经出过了)');
  }
  const reason = illegalReason(hand, state.currentTrick, card);
  if (reason !== null || !isLegalPlay(hand, state.currentTrick, card)) {
    return reject(state, reason ?? '这张牌现在不能出');
  }

  const next = clone(state);
  const order = next.currentTrick.length;
  const play: Play = { player, order, card: { ...card } };
  next.hands[player] = next.hands[player].filter((c) => c.id !== cardId);
  next.currentTrick.push(play);

  if (next.currentTrick.length === 3) {
    const result = resolveTrick(next.currentTrick);
    Object.entries(result.scores).forEach(([p, gain]) => {
      next.scores[Number(p)] += gain;
    });
    const record: TrickRecord = {
      trickIndex: next.tricks.length,
      leader: next.leader,
      leadColor: next.currentTrick[0].card.color,
      plays: next.currentTrick.map((p) => ({ ...p, card: { ...p.card } })),
      result,
    };
    next.tricks.push(record);
    next.lastResult = result;
    next.phase = 'reveal';
    next.activePlayer = player;
  } else {
    next.phase = 'handoff';
    // 一圈三人固定按座次轮转:领出者之后就是下一座位
    next.activePlayer = (player + 1) % 3;
  }
  return { state: next, accepted: true };
}

/** 亮牌说明屏点「继续」→ 进入下一圈交接,或牌尽结束 */
export function continueAfterReveal(state: GameState): ActionResult {
  const result = state.lastResult;
  if (state.phase !== 'reveal' || !result) {
    return reject(state, '当前没有待确认的结算');
  }
  const next = clone(state);
  next.currentTrick = [];
  next.leader = result.nextLeader;
  next.activePlayer = result.nextLeader;
  if (next.hands[0].length === 0) {
    next.phase = 'finished';
  } else {
    next.phase = 'handoff';
  }
  return { state: next, accepted: true };
}

/** 重新开局 */
export function resetGame(): GameState {
  return createGame();
}

/** 某玩家视角:只含自己的手牌;已公开的牌(本圈 + 历史各圈)对所有人可见 */
export function playerView(state: GameState, player: number) {
  return {
    me: player,
    myName: state.playerNames[player],
    myHand: state.hands[player],
    currentTrick: state.currentTrick,
    history: state.tricks,
    scores: state.scores,
    leader: state.leader,
    phase: state.phase,
    activePlayer: state.activePlayer,
    playerNames: state.playerNames,
    notice: state.notice,
    lastResult: state.lastResult,
    /** 别人的手牌只报数量,不暴露内容 */
    othersHandCounts: state.hands.map((h, i) => (i === player ? null : h.length)),
  };
}

/** 导出整局记录(复盘只依赖它,不依赖运行时状态) */
export function exportRecord(state: GameState): GameRecord {
  const deck = buildDeck();
  return {
    version: 1,
    playerNames: [...state.playerNames] as [string, string, string],
    deck,
    hands: dealHands(deck),
    tricks: state.tricks.map((t) => ({
      ...t,
      plays: t.plays.map((p) => ({ ...p, card: { ...p.card } })),
    })),
  };
}
