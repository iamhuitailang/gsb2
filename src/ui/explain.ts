// 把引擎的结构化「待说原因 / 互相等待环」翻译成可从场上现状追出的中文说明。

import type { BlockReason } from '../engine/engine';
import type { Script } from '../engine/types';

export function lineLabel(script: Script, id: string): string {
  const l = script.lines.find((x) => x.id === id);
  return l ? `${id}「${l.text}」` : id;
}

export function charName(script: Script, characterId: string): string {
  return script.characters.find((c) => c.id === characterId)?.name ?? characterId;
}

export function describeBlock(script: Script, reason: BlockReason): string {
  switch (reason.kind) {
    case 'removed':
      return '该句已被移除，不参加本场（仍留在场次回顾）。';
    case 'already':
      return '已经说过，且该句不可重复。';
    case 'waiting-all':
      return `需先听到：${reason.missing.map((id) => lineLabel(script, id)).join('、')}。`;
    case 'waiting-any':
      return `以下任一句被说过即可：${reason.candidates
        .map((id) => lineLabel(script, id))
        .join('、')}。`;
    case 'waiting-group': {
      const g = script.groups.find((x) => x.id === reason.groupId);
      return `需同组「${g?.label ?? reason.groupId}」中任一句被接替：${reason.members
        .map((id) => lineLabel(script, id))
        .join('、')}。`;
    }
    case 'prereq-removed':
      return `前置句 ${lineLabel(script, reason.lineId)} 已被移除，需先恢复它。`;
    case 'cycle':
      return `互相等待（死锁）：${reason.path
        .map((id) => lineLabel(script, id))
        .join(' → ')} → 回到 ${lineLabel(script, reason.path[0])}。需用一句开场句打破僵局。`;
  }
}

export function describeTrigger(script: Script, line: Script['lines'][number]): string {
  const t = line.trigger;
  switch (t.kind) {
    case 'start':
      return '开场即可说（允许抢先）';
    case 'after':
      return `必须等 ${t.lineIds.join('、')} 说完`;
    case 'anyOf':
      return `听到 ${t.lineIds.join(' 或 ')} 之一即可`;
    case 'group': {
      const g = script.groups.find((x) => x.id === t.groupId);
      return `同组「${g?.label ?? t.groupId}」任一句被接替即可`;
    }
  }
}
