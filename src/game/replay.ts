import { resolveTrick } from './rules';
import type { GameRecord, Play, ResolveResult, TrickRecord } from './types';

export interface ReplayedTrick {
  trickIndex: number;
  leader: number;
  leadColor: GameRecord['tricks'][number]['leadColor'];
  plays: Play[];
  /** 用记录里的出牌重新结算得到的结果 */
  recomputed: ResolveResult;
  /** 原局记录的结果 */
  recorded: ResolveResult;
  /** 重算结果与原局是否逐字段一致 */
  consistent: boolean;
}

export interface ReplayReport {
  totalTricks: number;
  allConsistent: boolean;
  tricks: ReplayedTrick[];
  /** 依据重算结果累计的总分,应与逐圈得分之和一致 */
  recomputedScores: [number, number, number];
}

function sameResult(a: ResolveResult, b: ResolveResult): boolean {
  return (
    a.kind === b.kind &&
    a.nextLeader === b.nextLeader &&
    JSON.stringify(a.scores) === JSON.stringify(b.scores) &&
    a.candidates.length === b.candidates.length &&
    (a.selectedPair === null) === (b.selectedPair === null) &&
    (a.selectedPair === null ||
      (a.selectedPair.players[0] === b.selectedPair!.players[0] &&
        a.selectedPair.players[1] === b.selectedPair!.players[1]))
  );
}

/**
 * 从出牌记录重新走一遍:不读原局的结算结论,
 * 只用 plays 重新调用规则引擎,再与原局逐圈比对分数与领牌人。
 */
export function replayRecord(record: GameRecord): ReplayReport {
  const scores: [number, number, number] = [0, 0, 0];
  const tricks: ReplayedTrick[] = record.tricks.map((t: TrickRecord, idx) => {
    const recomputed = resolveTrick(t.plays);
    Object.entries(recomputed.scores).forEach(([p, gain]) => {
      scores[Number(p)] += gain;
    });
    return {
      trickIndex: idx,
      leader: t.leader,
      leadColor: t.leadColor,
      plays: t.plays,
      recomputed,
      recorded: t.result,
      consistent: sameResult(recomputed, t.result),
    };
  });
  return {
    totalTricks: tricks.length,
    allConsistent: tricks.every((t) => t.consistent),
    tricks,
    recomputedScores: scores,
  };
}
