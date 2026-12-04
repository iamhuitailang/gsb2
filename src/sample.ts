// 内置固定样例：两段含重复词的文字、两种断行、三类校订符号，以及一个待粘贴片段。

import type { AppState, Block, Mark, Token } from './types'

let counter = 0
function t(text: string): Token {
  counter += 1
  return { id: `t${counter}`, text }
}

/** 按空白切词，标点粘附在前词上（中文排版习惯） */
function tokens(words: string[]): Token[] {
  return words.map(t)
}

export function createInitialState(): AppState {
  counter = 0

  // 甲段：『春天』出现两次（下标 0 与 8），用于验证“删前一个不会跳到后一个”
  const blockA: Block = {
    id: 'blockA',
    title: '甲段',
    breakMode: 'narrow',
    breaks: [6],
    tokens: tokens([
      '春天', '的', '早晨', '，', '风', '很', '轻', '，',
      '春天', '把', '花瓣', '吹', '落', '在', '窗台上', '。',
    ]),
  }

  // 乙段：与甲段有同名词（风 / 花瓣 / 春天），跨段连线指向这里
  const blockB: Block = {
    id: 'blockB',
    title: '乙段',
    breakMode: 'narrow',
    breaks: [8],
    tokens: tokens([
      '黄昏', '的', '风', '里', '，', '花瓣', '随', '溪水', '远走', '，',
      '春天', '只', '剩下', '回忆', '。',
    ]),
  }

  const a = blockA.tokens
  const b = blockB.tokens

  const marks: Mark[] = [
    {
      id: 'm-strike-a',
      type: 'strike',
      note: '删节：跨越首行断行的半句（很 → 落），窄栏下必须按行拆成多段',
      range: { blockId: 'blockA', fromId: a[5].id, toId: a[12].id },
      ghosts: {},
      history: [{ at: Date.now(), action: '创建', detail: '删除线锚定甲段第 6–13 个词（跨断行点）' }],
    },
    {
      id: 'm-caret-a',
      type: 'caret',
      note: '插入：第一处春天之后补“依旧”',
      point: { blockId: 'blockA', tokenId: a[0].id },
      insertText: '依旧',
      ghosts: {},
      history: [{ at: Date.now(), action: '创建', detail: '尖号锚定甲段第 1 个词『春天』之后' }],
    },
    {
      id: 'm-link-ab',
      type: 'link',
      note: '互见：甲段花瓣与乙段花瓣指同一意象',
      from: { blockId: 'blockA', tokenId: a[10].id },
      to: { blockId: 'blockB', tokenId: b[5].id },
      ghosts: {},
      history: [{ at: Date.now(), action: '创建', detail: '连线：甲段『花瓣』 → 乙段『花瓣』' }],
    },
    {
      id: 'm-caret-b',
      type: 'caret',
      note: '插入：远走之后补“了”',
      point: { blockId: 'blockB', tokenId: b[8].id },
      insertText: '了',
      ghosts: {},
      history: [{ at: Date.now(), action: '创建', detail: '尖号锚定乙段『远走』之后' }],
    },
  ]

  // 待粘贴半段的权威副本放在 paste.ts 的 CLIPBOARD_FRAGMENT；此处保留数据结构说明见 README
  return {
    blocks: [blockA, blockB],
    marks,
    traces: [
      {
        at: Date.now(),
        markId: '-',
        markType: 'link',
        level: 'info',
        message: '样例已载入：两段文字、4 条校订、1 个待粘贴片段',
      },
    ],
    selectedMarkId: null,
  }
}
