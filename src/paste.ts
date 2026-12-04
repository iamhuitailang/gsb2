// 粘贴带校订的片段：片段内引用随内容整体转移；片段外引用必须由用户选择处理方式。
// 注意：挂起(dangle)用合成 ghost id，绝不直接填正文中现存的 tokenId——
// 否则外部引用会“碰巧解析成功”，等同于默默指错。

import { store, nextId } from './store'
import type { ExternalPolicy, Fragment, FragmentMark, Mark, FragPoint } from './types'
import type { AnchorPart } from './operations'

/** 固定的“半段”剪贴板样例 */
export const CLIPBOARD_FRAGMENT: Fragment = {
  id: 'frag1',
  label: '半段校订稿',
  tokens: ['溪水', '带着', '花瓣', '奔向', '远处', '。'],
  marks: [
    {
      type: 'caret',
      note: '片段内插入：溪水之后补“清凉的”',
      point: { localIndex: 0 },
      insertText: '清凉的',
    },
    {
      type: 'strike',
      note: '片段内删节：带着花瓣',
      from: { localIndex: 1 },
      to: { localIndex: 2 },
    },
    {
      type: 'link',
      note: '片段外引用：片段花瓣 → 甲段花瓣（粘贴时需人工选择处理方式）',
      from: { localIndex: 2 },
      to: { localIndex: -1, externalText: '花瓣' },
    },
  ],
}

export interface PastedExternal {
  fragmentMark: FragmentMark
  part: AnchorPart
  externalText: string
}

/** 找出片段中所有外部引用，弹窗时逐条要求处理 */
export function externalRefs(fragment: Fragment): PastedExternal[] {
  const out: PastedExternal[] = []
  const collect = (fp: FragPoint, fm: FragmentMark, part: AnchorPart): void => {
    if (fp.localIndex < 0) out.push({ fragmentMark: fm, part, externalText: fp.externalText ?? '未知' })
  }
  for (const fm of fragment.marks) {
    if (fm.type === 'caret') collect(fm.point, fm, 'point')
    else if (fm.type === 'link') {
      collect(fm.from, fm, 'from')
      collect(fm.to, fm, 'to')
    } else {
      collect(fm.from, fm, 'range-from')
      collect(fm.to, fm, 'range-to')
    }
  }
  return out
}

function mapPoint(fm: FragmentMark, part: AnchorPart, localToNew: Map<number, string>, targetBlockId: string,
  policy: ExternalPolicy, markId: string, ghosts: Record<string, string>, externalText: string) {
  const fragPoint =
    fm.type === 'caret' ? fm.point :
    fm.type === 'link' ? (part === 'from' ? fm.from : fm.to) :
    (part === 'range-from' ? fm.from : fm.to)

  if (fragPoint.localIndex >= 0) {
    const newId = localToNew.get(fragPoint.localIndex)
    if (!newId) throw new Error('片段内锚点解析失败')
    return { blockId: targetBlockId, tokenId: newId }
  }

  // 片段外引用
  if (policy === 'dangle') {
    const ghostId = `ghost-${markId}-${part}`
    ghosts[ghostId] = externalText
    return { blockId: targetBlockId, tokenId: ghostId }
  }
  if (policy === 'drop') {
    return null
  }
  // reanchor：在目标段按原文找同名词，取第一次出现；找不到则退回挂起并提示
  const block = store.getBlock(targetBlockId)
  const hit = block?.tokens.find((tk) => tk.text === externalText)
  if (hit) return { blockId: targetBlockId, tokenId: hit.id }
  const ghostId = `ghost-${markId}-${part}`
  ghosts[ghostId] = externalText
  return { blockId: targetBlockId, tokenId: ghostId }
}

export interface PasteResult {
  appended: number
  createdMarks: number
  external: { text: string; policy: ExternalPolicy; resolved: boolean }[]
}

export function pasteFragment(targetBlockId: string, policy: ExternalPolicy): PasteResult {
  const fragment = CLIPBOARD_FRAGMENT
  const result: PasteResult = { appended: 0, createdMarks: 0, external: [] }

  store.update((s) => {
    const block = s.blocks.find((b) => b.id === targetBlockId)
    if (!block) return

    const startAt = block.tokens.length
    const localToNew = new Map<number, string>()
    fragment.tokens.forEach((text, i) => {
      const id = nextId('t')
      localToNew.set(i, id)
      block.tokens.push({ id, text })
    })
    result.appended = fragment.tokens.length

    for (const fm of fragment.marks) {
      const markId = nextId('m')
      const ghosts: Record<string, string> = {}
      let mark: Mark | null = null

      if (fm.type === 'caret') {
        const p = mapPoint(fm, 'point', localToNew, targetBlockId, policy, markId, ghosts,
          fm.point.localIndex < 0 ? (fm.point.externalText ?? '') : '')
        if (!p) {
          result.external.push({ text: fm.note, policy, resolved: false })
          continue
        }
        mark = { id: markId, type: 'caret', note: `[粘贴] ${fm.note}`, point: p, insertText: fm.insertText, ghosts,
          history: [{ at: Date.now(), action: '粘贴转移', detail: `片段内尖号随内容落到新段第 ${startAt + fm.point.localIndex + 1} 词` }] }
      } else if (fm.type === 'strike') {
        const from = mapPoint(fm, 'range-from', localToNew, targetBlockId, policy, markId, ghosts,
          fm.from.localIndex < 0 ? (fm.from.externalText ?? '') : '')
        const to = mapPoint(fm, 'range-to', localToNew, targetBlockId, policy, markId, ghosts,
          fm.to.localIndex < 0 ? (fm.to.externalText ?? '') : '')
        if (!from || !to) {
          result.external.push({ text: fm.note, policy, resolved: false })
          continue
        }
        mark = { id: markId, type: 'strike', note: `[粘贴] ${fm.note}`, range: { blockId: targetBlockId, fromId: from.tokenId, toId: to.tokenId },
          ghosts, history: [{ at: Date.now(), action: '粘贴转移', detail: '片段内删除线随内容整体转移' }] }
      } else {
        const from = mapPoint(fm, 'from', localToNew, targetBlockId, policy, markId, ghosts,
          fm.from.localIndex < 0 ? (fm.from.externalText ?? '') : '')
        const to = mapPoint(fm, 'to', localToNew, targetBlockId, policy, markId, ghosts,
          fm.to.localIndex < 0 ? (fm.to.externalText ?? '') : '')
        if (!from || !to) {
          result.external.push({ text: fm.note, policy, resolved: false })
          continue
        }
        mark = { id: markId, type: 'link', note: `[粘贴] ${fm.note}`, from, to, ghosts,
          history: [{ at: Date.now(), action: '粘贴转移', detail: `外部引用处理方式：${policyLabel(policy)}` }] }
        if (fm.from.localIndex < 0) result.external.push({ text: fm.from.externalText ?? '', policy, resolved: true })
        if (fm.to.localIndex < 0) result.external.push({ text: fm.to.externalText ?? '', policy, resolved: policy === 'reanchor' })
      }

      if (mark) {
        s.marks.push(mark)
        result.createdMarks += 1
      }
    }

    store.log('-', 'caret', 'ok',
      `片段已粘贴到${block.title}：${result.appended} 个词、${result.createdMarks} 条校订；外部引用策略＝${policyLabel(policy)}`)
  })

  return result
}

export function policyLabel(p: ExternalPolicy): string {
  return p === 'dangle' ? '挂起待处理（不猜指）' : p === 'drop' ? '丢弃该引用' : '按同名词重新指定'
}
