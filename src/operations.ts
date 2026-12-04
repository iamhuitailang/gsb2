// 正文编辑操作：删除/插入只改 token 集合；标记引用的 id 不重排，缺失则挂起，绝不自动跳指。

import { store, nextId } from './store'
import type { Block, Mark } from './types'
import { sameTextCandidates, tokenIndex } from './anchors'

function adjustBreaksOnDelete(block: Block, removed: number): void {
  block.breaks = block.breaks
    .filter((b) => b !== removed)
    .map((b) => (b > removed ? b - 1 : b))
    .filter((b) => b >= 0 && b < block.tokens.length - 1)
}

function adjustBreaksOnInsert(block: Block, at: number): void {
  block.breaks = block.breaks.map((b) => (b >= at ? b + 1 : b))
}

function referencedIds(mark: Mark): string[] {
  if (mark.type === 'caret') return [mark.point.tokenId]
  if (mark.type === 'link') return [mark.from.tokenId, mark.to.tokenId]
  return [mark.range.fromId, mark.range.toId]
}

/** 删除一个词：所有引用它的标记记录幽灵原文并进入挂起/缺失态 */
export function deleteToken(blockId: string, tokenId: string): void {
  store.update((s) => {
    const block = s.blocks.find((b) => b.id === blockId)
    if (!block) return
    const idx = tokenIndex(block, tokenId)
    if (idx < 0) return
    const removed = block.tokens[idx]

    for (const mark of s.marks) {
      if (!referencedIds(mark).includes(tokenId)) continue
      mark.ghosts[tokenId] = removed.text
      const detail =
        mark.type === 'strike'
          ? `锚点『${removed.text}』随正文删除，端点挂起（不会自动改指同名词）`
          : `锚点『${removed.text}』随正文删除，标记挂起（不会自动改指同名词）`
      store.history(mark, '锚点缺失', detail)
      store.log(mark.id, mark.type, 'danger', `${mark.note}：${detail}`)
    }

    block.tokens.splice(idx, 1)
    adjustBreaksOnDelete(block, idx)
  })
}

export function insertTokenAfter(blockId: string, tokenId: string | null, text: string): void {
  const clean = text.trim()
  if (!clean) return
  store.update((s) => {
    const block = s.blocks.find((b) => b.id === blockId)
    if (!block) return
    const token = { id: nextId('t'), text: clean }
    if (tokenId === null) {
      block.tokens.push(token)
    } else {
      const idx = tokenIndex(block, tokenId)
      if (idx < 0) return
      block.tokens.splice(idx + 1, 0, token)
      adjustBreaksOnInsert(block, idx + 1)
    }
    store.log('-', 'caret', 'info', `${block.title} 插入新词『${clean}』（新 id，无标记自动挂接）`)
  })
}

export function setBreakMode(blockId: string, mode: Block['breakMode']): void {
  store.update((s) => {
    const block = s.blocks.find((b) => b.id === blockId)
    if (!block) return
    block.breakMode = mode
    store.log('-', 'strike', 'info', `${block.title} 切换为${mode === 'narrow' ? '窄栏断行' : '自然流动'}，跨行标记重新拆分渲染`)
  })
}

/** 固定样例第一步：把首行加长（第一个断行点后移两位） */
export function extendFirstLine(blockId: string): void {
  store.update((s) => {
    const block = s.blocks.find((b) => b.id === blockId)
    if (!block || block.breaks.length === 0) return
    const first = block.breaks[0]
    const target = Math.min(first + 2, block.tokens.length - 2)
    block.breaks = [target, ...block.breaks.slice(1).map((b) => b)]
    store.log('-', 'strike', 'ok', `${block.title} 首行加长：断行点 ${first} → ${target}，所有标记按新位置重排`)
  })
}

/** 固定样例第二步：删掉段内第一个同名重复词，验证尖号不跳到第二个 */
export function deleteFirstOccurrence(blockId: string, text: string): void {
  const block = store.getBlock(blockId)
  const target = block?.tokens.find((tk) => tk.text === text)
  if (target) deleteToken(blockId, target.id)
}

export type AnchorPart = 'point' | 'from' | 'to' | 'range-from' | 'range-to'

/** 人工显式重指定锚点：只在用户选择后发生，候选仅限同名词 */
export function reanchor(markId: string, part: AnchorPart, newTokenId: string): void {
  store.update((s) => {
    const mark = s.marks.find((m) => m.id === markId)
    if (!mark) return
    let oldId = ''
    let blockId = ''
    if (mark.type === 'caret' && part === 'point') {
      oldId = mark.point.tokenId
      blockId = mark.point.blockId
      mark.point = { blockId, tokenId: newTokenId }
    } else if (mark.type === 'link' && (part === 'from' || part === 'to')) {
      const ref = part === 'from' ? mark.from : mark.to
      oldId = ref.tokenId
      blockId = ref.blockId
      ref.tokenId = newTokenId
    } else if (mark.type === 'strike' && (part === 'range-from' || part === 'range-to')) {
      oldId = part === 'range-from' ? mark.range.fromId : mark.range.toId
      blockId = mark.range.blockId
      if (part === 'range-from') mark.range.fromId = newTokenId
      else mark.range.toId = newTokenId
    } else {
      return
    }
    const block = s.blocks.find((b) => b.id === blockId)
    const tk = block?.tokens.find((x) => x.id === newTokenId)
    const detail = `人工重指定：${oldId}（${mark.ghosts[oldId] ?? '已缺失'}）→ 『${tk?.text ?? newTokenId}』`
    store.history(mark, '重指定', detail)
    store.log(markId, mark.type, 'ok', detail)
    if (oldId && mark.ghosts[oldId]) {
      store.history(mark, '幽灵归档', `原锚点原文『${mark.ghosts[oldId]}』保留在校样记录中`)
    }
  })
}

export function dropMark(markId: string): void {
  store.update((s) => {
    const mark = s.marks.find((m) => m.id === markId)
    if (!mark) return
    s.marks = s.marks.filter((m) => m.id !== markId)
    s.selectedMarkId = null
    store.log(markId, mark.type, 'warn', `标记已丢弃：${mark.note}`)
  })
}

export function candidatesForGhost(markId: string): { blockId: string; text: string; part: AnchorPart }[] {
  const mark = store.getMark(markId)
  if (!mark) return []
  const out: { blockId: string; text: string; part: AnchorPart }[] = []
  const push = (blockId: string, id: string, part: AnchorPart) => {
    const text = mark.ghosts[id]
    if (text) out.push({ blockId, text, part })
  }
  if (mark.type === 'caret') push(mark.point.blockId, mark.point.tokenId, 'point')
  if (mark.type === 'link') {
    if (mark.ghosts[mark.from.tokenId]) push(mark.from.blockId, mark.from.tokenId, 'from')
    if (mark.ghosts[mark.to.tokenId]) push(mark.to.blockId, mark.to.tokenId, 'to')
  }
  if (mark.type === 'strike') {
    if (mark.ghosts[mark.range.fromId]) push(mark.range.blockId, mark.range.fromId, 'range-from')
    if (mark.ghosts[mark.range.toId]) push(mark.range.blockId, mark.range.toId, 'range-to')
  }
  return out
}

export { sameTextCandidates }
