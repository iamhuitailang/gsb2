// 纯函数推导“待处理提示”：半段范围、跨行拆分、缺失锚点，全部由当前模型算出。

import type { AppState, Block, PendingWarning, Mark } from './types'
import { isPointLive, isRangeLive, markStatus, tokenIndex } from './anchors'

export function visualLines(block: Block): { tokens: Block['tokens']; startIndex: number }[] {
  const breaks = block.breakMode === 'narrow' ? block.breaks : []
  const lines: { tokens: Block['tokens']; startIndex: number }[] = []
  let start = 0
  for (const br of breaks) {
    if (br < 0 || br >= block.tokens.length - 1) continue
    lines.push({ tokens: block.tokens.slice(start, br + 1), startIndex: start })
    start = br + 1
  }
  lines.push({ tokens: block.tokens.slice(start), startIndex: start })
  return lines.filter((l) => l.tokens.length > 0)
}

function lineOf(block: Block, tokenId: string): number {
  const idx = tokenIndex(block, tokenId)
  if (idx < 0) return -1
  let line = 0
  for (const l of visualLines(block)) {
    const end = l.startIndex + l.tokens.length - 1
    if (idx <= end) return line
    line += 1
  }
  return line
}

export function deriveWarnings(state: AppState): PendingWarning[] {
  const out: PendingWarning[] = []
  for (const mark of state.marks) {
    const status = markStatus(state, mark)

    if (mark.type === 'strike') {
      const block = state.blocks.find((b) => b.id === mark.range.blockId)
      const r = isRangeLive(state, mark.range)
      if (r.partial) {
        out.push({
          id: `${mark.id}-half`,
          markId: mark.id,
          kind: 'half-range',
          message: `删除线只剩半个范围：${mark.ghosts[mark.range.fromId] ?? mark.ghosts[mark.range.toId] ?? '一端'} 已随文字消失，等待重指定或丢弃`,
        })
      } else if (status === 'lost') {
        out.push({
          id: `${mark.id}-lost`,
          markId: mark.id,
          kind: 'edge-clip',
          message: '删除线整个范围都不在正文中了，标记原样保留在校样里，无落点',
        })
      } else if (block) {
        const l1 = lineOf(block, mark.range.fromId)
        const l2 = lineOf(block, mark.range.toId)
        if (l1 !== l2) {
          out.push({
            id: `${mark.id}-cross`,
            markId: mark.id,
            kind: 'half-range',
            message: `删除线横跨第 ${l1 + 1}–${l2 + 1} 行：窄栏已按行拆成 ${l2 - l1 + 1} 段渲染，仍属于同一条校订关系`,
          })
        }
      }
    }

    if (mark.type === 'caret' && status === 'lost') {
      out.push({
        id: `${mark.id}-lost`,
        markId: mark.id,
        kind: 'edge-clip',
        message: `插入尖号的落点已删除（原文锚点：${mark.ghosts[mark.point.tokenId] ?? '未知'}），插入内容“${mark.insertText}”挂起待处理`,
      })
    }

    if (mark.type === 'link') {
      const f = isPointLive(state, mark.from)
      const t = isPointLive(state, mark.to)
      if (f !== t) {
        const ghostId = f ? mark.to.tokenId : mark.from.tokenId
        out.push({
          id: `${mark.id}-half`,
          markId: mark.id,
          kind: 'half-range',
          message: `连线只剩一端，缺失端原文：${mark.ghosts[ghostId] ?? '未知'}，等待重指定或丢弃`,
        })
      } else if (!f && !t) {
        out.push({
          id: `${mark.id}-lost`,
          markId: mark.id,
          kind: 'edge-clip',
          message: '连线两端都已缺失，关系原样保留，无落点',
        })
      }
    }
  }
  return out
}

export function marksOnToken(state: AppState, blockId: string, tokenId: string): Mark[] {
  return state.marks.filter((m) => {
    if (m.type === 'caret') return m.point.blockId === blockId && m.point.tokenId === tokenId
    if (m.type === 'link')
      return (
        (m.from.blockId === blockId && m.from.tokenId === tokenId) ||
        (m.to.blockId === blockId && m.to.tokenId === tokenId)
      )
    const r = m.range
    if (r.blockId !== blockId) return false
    const block = state.blocks.find((b) => b.id === blockId)
    if (!block) return false
    const from = tokenIndex(block, r.fromId)
    const to = tokenIndex(block, r.toId)
    const cur = tokenIndex(block, tokenId)
    return cur >= 0 && from >= 0 && to >= 0 && cur >= Math.min(from, to) && cur <= Math.max(from, to)
  })
}
