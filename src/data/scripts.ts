// 内置角色与剧本。时间用「动作序号」表示，不做真实录音。

import type { Character, Script } from '../engine/types';

export const CHARACTERS: Character[] = [
  { id: 'host', name: '主持人', color: '#2563eb' },
  { id: 'guest', name: '嘉宾', color: '#d97706' },
  { id: 'board', name: '白板员', color: '#059669' },
];

export const SCRIPTS: Script[] = [
  {
    id: 'main',
    title: '白板流程 · 主剧本',
    description:
      '含开场可抢先、必须等待、同类句接替、可重复，以及一组互相等待的台词，用于演练改口与遗漏。',
    characters: CHARACTERS,
    groups: [
      { id: 'greeting', label: '开场问候（同类接替）' },
      { id: 'wrap', label: '收尾（同类接替）' },
    ],
    lines: [
      {
        id: 'L1',
        characterId: 'host',
        text: '各位好，我们开始今天的白板流程。',
        trigger: { kind: 'start' },
        mandatory: true,
        repeatable: false,
        groupId: 'greeting',
      },
      {
        id: 'L2',
        characterId: 'guest',
        text: '大家好，我是今天的嘉宾。',
        trigger: { kind: 'start' },
        mandatory: false,
        repeatable: false,
        groupId: 'greeting',
      },
      {
        id: 'L3',
        characterId: 'host',
        text: '先确认一下今天要解决的三个问题。',
        trigger: { kind: 'after', lineIds: ['L1'] },
        mandatory: true,
        repeatable: false,
      },
      {
        id: 'L4',
        characterId: 'board',
        text: '我把三个问题写到白板左上角。',
        trigger: { kind: 'after', lineIds: ['L3'] },
        mandatory: true,
        repeatable: false,
      },
      {
        id: 'L5',
        characterId: 'host',
        text: '有没有人补充？（可重复追问）',
        trigger: { kind: 'anyOf', lineIds: ['L3', 'L4'] },
        mandatory: false,
        repeatable: true,
      },
      {
        id: 'L6',
        characterId: 'guest',
        text: '我补充一个边界情况。',
        trigger: { kind: 'after', lineIds: ['L5'] },
        mandatory: false,
        repeatable: false,
      },
      // 互相等待：L7 等 L8，L8 等 L7 —— 不打破僵局谁也说不出
      {
        id: 'L7',
        characterId: 'board',
        text: '等你点头我就画流程图。',
        trigger: { kind: 'after', lineIds: ['L8'] },
        mandatory: true,
        repeatable: false,
      },
      {
        id: 'L8',
        characterId: 'guest',
        text: '你先画，我看完再点头。',
        trigger: { kind: 'after', lineIds: ['L7'] },
        mandatory: true,
        repeatable: false,
      },
      {
        id: 'L9',
        characterId: 'host',
        text: '那就我来打破僵局，先定第一步。',
        trigger: { kind: 'start' },
        mandatory: false,
        repeatable: false,
      },
      {
        id: 'L10',
        characterId: 'board',
        text: '收到，我归档这一版白板。',
        trigger: { kind: 'anyOf', lineIds: ['L7', 'L9'] },
        mandatory: true,
        repeatable: false,
        groupId: 'wrap',
      },
      {
        id: 'L11',
        characterId: 'host',
        text: '今天就到这里，谢谢大家。',
        trigger: { kind: 'after', lineIds: ['L10'] },
        mandatory: true,
        repeatable: false,
        groupId: 'wrap',
      },
    ],
  },
  {
    id: 'trap',
    title: '固定例子 · 三句读完却漏一条必说',
    description:
      '只有三句，表面上三句都念完了，但其中必说的「确认规则」需要先有人开场；跳过开场直接念后两句时，必说提示被遗漏。',
    characters: CHARACTERS,
    groups: [],
    lines: [
      {
        id: 'T1',
        characterId: 'host',
        text: '我们开始（开场，可抢先）。',
        trigger: { kind: 'start' },
        mandatory: true,
        repeatable: false,
      },
      {
        id: 'T2',
        characterId: 'board',
        text: '确认一下白板规则。',
        trigger: { kind: 'after', lineIds: ['T1'] },
        mandatory: true,
        repeatable: false,
      },
      {
        id: 'T3',
        characterId: 'guest',
        text: '我同意，散会。',
        trigger: { kind: 'after', lineIds: ['T2'] },
        mandatory: true,
        repeatable: false,
      },
    ],
  },
];

export function getScript(id: string): Script {
  const s = SCRIPTS.find((x) => x.id === id);
  if (!s) throw new Error(`未知剧本: ${id}`);
  return s;
}
