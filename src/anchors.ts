// 锚点解析：token id 是稳定身份，同名重复词靠“段内第几次出现”来核对，绝不自动跳指。

import type { AppState, Block, Mark, MarkStatus, PointRef, RangeRef } from './types'

export function tokenIndex(block: Block, tokenId: string): number {
  return block.tokens.findIndex((tk) => tk.id === tokenId)
}

export function findBlock(state: AppState, blockId: string): Block | undefined {
  return state.blocks.find((b) => b.id === blockId)
}

export function isPointLive(state: AppState, ref: PointRef): boolean {
  const block = findBlock(state, ref.blockId)
  return !!block && tokenIndex(block, ref.tokenId) >= 0
}

export function isRangeLive(state: AppState, ref: RangeRef): { live: boolean; partial: boolean } {
  const block = findBlock(state, ref.blockId)
  if (!block) return { live: false, partial: false }
  const fromOk = tokenIndex(block, ref.fromId) >= 0
  const toOk = tokenIndex(block, ref.toId) >= 0
  return { live: fromOk && toOk, partial: fromOk !== toOk }
}

export function markStatus(state: AppState, mark: Mark): MarkStatus {
  if (mark.type === 'caret') {
    return isPointLive(state, mark.point) ? 'ok' : 'lost'
  }
  if (mark.type === 'link') {
    const f = isPointLive(state, mark.from)
    const t = isPointLive(state, mark.to)
    if (f && t) return 'ok'
    if (!f && !t) return 'lost'
    return 'dangling'
  }
  const r = isRangeLive(state, mark.range)
  if (r.live) return 'ok'
  return r.partial ? 'dangling' : 'lost'
}

/** 该 token 是本段内同名词的第几次出现（1 起），用于人工核对 */
export function ordinalOf(block: Block, tokenId: string): number {
  const idx = tokenIndex(block, tokenId)
  if (idx < 0) return -1
  const text = block.tokens[idx].text
  let n = 0
  for (let i = 0; i <= idx; i++) {
    if (block.tokens[i].text === text) n += 1
  }
  return n
}

export function sameTextCount(block: Block, text: string): number {
  return block.tokens.filter((tk) => tk.text === text).length
}

/** 段内所有同名词候选，供“重新指定锚点”时显式选择（不做自动跳转） */
export function sameTextCandidates(state: AppState, blockId: string, text: string) {
  const block = findBlock(state, blockId)
  if (!block) return []
  return block.tokens
    .map((tk, i) => ({ token: tk, index: i, ordinal: ordinalOf(block, tk.id) }))
    .filter((c) => c.token.text === text)
}

export interface AnchorChip {
  role: string
  blockId: string
  tokenId: string | null
  ghostText: string | null
  label: string
}

function pointChip(state: AppState, role: string, ref: PointRef, ghost?: string): AnchorChip {
  const block = findBlock(state, ref.blockId)
  const idx = block ? tokenIndex(block, ref.tokenId) : -1
  if (block && idx >= 0) {
    const tk = block.tokens[idx]
    const ord = ordinalOf(block, tk.id)
    const total = sameTextCount(block, tk.text)
    const ordText = total > 1 ? `（第${ord}/${total}次出现）` : ''
    return {
      role,
      blockId: block.id,
      tokenId: tk.id,
      ghostText: null,
      label: `${block.title}『${tk.text}』${ordText}`,
    }
  }
  return {
    role,
    blockId: ref.blockId,
    tokenId: null,
    ghostText: ghost ?? ref.tokenId,
    label: `${block?.title ?? ref.blockId} 内原锚点已缺失（原文：${ghost ?? '未知'}）`,
  }
}

export function anchorChips(state: AppState, mark: Mark): AnchorChip[] {
  if (mark.type === 'caret') {
    return [pointChip(state, '尖号位置', mark.point, mark.ghosts[mark.point.tokenId])]
  }
  if (mark.type === 'link') {
    return [
      pointChip(state, '起点', mark.from, mark.ghosts[mark.from.tokenId]),
      pointChip(state, '终点', mark.to, mark.ghosts[mark.to.tokenId]),
    ]
  }
  const block = findBlock(state, mark.range.blockId)
  const fromIdx = block ? tokenIndex(block, mark.range.fromId) : -1
  const toIdx = block ? tokenIndex(block, mark.range.toId) : -1
  const mk = (role: string, id: string, idx: number): AnchorChip => {
    if (block && idx >= 0) {
      const tk = block.tokens[idx]
      return { role, blockId: block.id, tokenId: tk.id, ghostText: null, label: `${block.title}『${tk.text}』` }
    }
    return {
      role,
      blockId: mark.range.blockId,
      tokenId: null,
      ghostText: mark.ghosts[id] ?? id,
      label: `${block?.title ?? mark.range.blockId} 内范围端点已缺失（原文：${mark.ghosts[id] ?? '未知'}）`,
    }
  }
  return [mk('范围起', mark.range.fromId, fromIdx), mk('范围止', mark.range.toId, toIdx)]
}

export const MARK_TYPE_LABEL: Record<Mark['type'], string> = {
  strike: '删除线',
  caret: '插入尖号',
  link: '互见连线',
}

export const STATUS_LABEL: Record<MarkStatus, string> = {
  ok: '锚定正常',
  dangling: '半悬挂（一端缺失）',
  lost: '锚点缺失',
}
