// 笔迹覆盖层：读取 token 的实时 getBoundingClientRect 绘制，纯展示层。
// 模型改了 → 重新渲染 → 本层重算，所以笔迹永远“跟着词走”，而不是停在旧像素上。

import type { AppState, Mark } from './types'
import { isPointLive, isRangeLive, markStatus } from './anchors'
import { visualLines } from './warnings'

const NS = 'http://www.w3.org/2000/svg'

function el<K extends keyof SVGElementTagNameMap>(name: K): SVGElementTagNameMap[K] {
  return document.createElementNS(NS, name) as SVGElementTagNameMap[K]
}

function setAttrs(node: SVGElement, attrs: Record<string, string | number>): void {
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v))
}

function tokenEl(blockId: string, tokenId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-token-id="${tokenId}"][data-block-id="${blockId}"]`)
}

function rectOf(node: HTMLElement, container: HTMLElement): DOMRect {
  const c = container.getBoundingClientRect()
  const r = node.getBoundingClientRect()
  return new DOMRect(r.left - c.left, r.top - c.top, r.width, r.height)
}

function drawStrike(svg: SVGSVGElement, container: HTMLElement, state: AppState, mark: Extract<Mark, { type: 'strike' }>): void {
  const status = markStatus(state, mark)
  const block = state.blocks.find((b) => b.id === mark.range.blockId)
  const r = isRangeLive(state, mark.range)

  if (block && (r.live || r.partial)) {
    // 用视觉行把范围切成多段：窄栏换行后每一段都画，同属一条校订（共享同一 mark 颜色/点击）
    const lines = visualLines(block)
    const fromIdx = block.tokens.findIndex((tk) => tk.id === mark.range.fromId)
    const toIdx = block.tokens.findIndex((tk) => tk.id === mark.range.toId)
    // 缺失端（-1）不参与夹取：范围收敛到尚存端，半段删除线仍要画出来
    const present = [fromIdx, toIdx].filter((i) => i >= 0)
    const lo = Math.min(...present)
    const hi = Math.max(...present)
    lines.forEach((line, lineNo) => {
      const lineLo = line.startIndex
      const lineHi = line.startIndex + line.tokens.length - 1
      const overlapLo = Math.max(lo, lineLo)
      const overlapHi = Math.min(hi, lineHi)
      if (overlapLo > overlapHi) return
      const first = block.tokens[overlapLo]
      const last = block.tokens[overlapHi]
      const n1 = tokenEl(block.id, first.id)
      const n2 = tokenEl(block.id, last.id)
      if (n1 && n2) {
        const r1 = rectOf(n1, container)
        const r2 = rectOf(n2, container)
        const x = r1.left - 2
        const y = r1.top
        const w = r2.right - r1.left + 4
        const h = r1.height
        const g = el('g')
        g.setAttribute('data-mark-id', mark.id)
        g.style.cursor = 'pointer'
        const box = el('rect')
        setAttrs(box, {
          x, y: y + 2, width: w, height: h - 4, rx: 4,
          fill: 'rgba(192, 57, 43, 0.10)', stroke: '#c0392b', 'stroke-width': 1.4, 'stroke-dasharray': r.partial ? '5 3' : 'none',
        })
        const line = el('line')
        setAttrs(line, { x1: x + 3, y1: y + h / 2 + 1, x2: x + w - 3, y2: y + h / 2 + 1, stroke: '#c0392b', 'stroke-width': 2 })
        g.append(box, line)
        if (lineNo > 0) {
          // 紧凑角标：白底细红圈数字，避免整行文字压住上下行正文
          const badge = el('circle')
          setAttrs(badge, { cx: x + 7, cy: y + 8, r: 7, fill: '#fff', stroke: '#c0392b', 'stroke-width': 1.2 })
          const num = el('text')
          setAttrs(num, { x: x + 7, y: y + 11.5, 'font-size': 9, fill: '#c0392b', 'text-anchor': 'middle' })
          num.textContent = String(lineNo + 1)
          g.append(badge, num)
        }
        svg.append(g)
      }
    })
  }

  if (status === 'lost') {
    // 整段丢失：提示贴在块顶，原标注保留在数据里
    const g = el('g')
    g.setAttribute('data-mark-id', mark.id)
    const tag = el('text')
    const anchor = lastKnownAnchor(container, block)
    setAttrs(tag, { x: anchor.x, y: anchor.y - 6, 'font-size': 11, fill: '#8a4b08' })
    tag.textContent = '◌ 删除线无落点（整个范围已随正文消失，原标注保留）'
    g.append(tag)
    svg.append(g)
  } else if (r.partial) {
    // 只剩半个范围：把缺失端原文标在尚存端附近
    const missingText = mark.ghosts[mark.range.fromId] ?? mark.ghosts[mark.range.toId] ?? '?'
    const liveId = fromIdxLive(block, mark.range.fromId) ? mark.range.fromId : mark.range.toId
    const g = el('g')
    g.setAttribute('data-mark-id', mark.id)
    const tag = el('text')
    const liveNode = tokenEl(mark.range.blockId, liveId)
    const anchor = liveNode ? rectOf(liveNode, container) : lastKnownAnchor(container, block)
    setAttrs(tag, { x: anchor.x, y: anchor.y - 6, 'font-size': 11, fill: '#8a4b08' })
    tag.textContent = `◌ 半段删除线：缺失端「${missingText}」挂起中`
    g.append(tag)
    svg.append(g)
  }
}

function fromIdxLive(block: { tokens: { id: string }[] } | undefined, id: string): boolean {
  return !!block && block.tokens.some((tk) => tk.id === id)
}

function lastKnownAnchor(container: HTMLElement, block: { id: string } | undefined): { x: number; y: number } {
  if (block) {
    const anyNode = document.querySelector<HTMLElement>(`[data-block-id="${block.id}"] [data-token-id]`)
      ?? document.querySelector<HTMLElement>(`[data-block-id="${block.id}"]`)
    if (anyNode) {
      const r = rectOf(anyNode, container)
      return { x: r.left, y: r.top }
    }
  }
  return { x: 8, y: 16 }
}

function drawCaret(svg: SVGSVGElement, container: HTMLElement, state: AppState, mark: Extract<Mark, { type: 'caret' }>): void {
  const live = isPointLive(state, mark.point)
  const node = live ? tokenEl(mark.point.blockId, mark.point.tokenId) : null
  const g = el('g')
  g.setAttribute('data-mark-id', mark.id)
  g.style.cursor = 'pointer'

  if (node) {
    const r = rectOf(node, container)
    // 尖号画在词的上缘，标签在右侧同一基线，避免与行内删除线碰撞
    const cx = r.right - 2
    const cy = r.top + 3
    const caret = el('path')
    setAttrs(caret, {
      d: `M ${cx - 5} ${cy + 7} L ${cx} ${cy} L ${cx + 5} ${cy + 7}`,
      fill: 'none', stroke: '#1f6f8b', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    })
    const label = el('text')
    setAttrs(label, { x: cx + 8, y: cy + 8, 'font-size': 11, fill: '#1f6f8b' })
    label.textContent = `∧ 插入「${mark.insertText}」`
    g.append(caret, label)
  } else {
    const block = state.blocks.find((b) => b.id === mark.point.blockId)
    const anchor = lastKnownAnchor(container, block)
    const tag = el('text')
    setAttrs(tag, { x: anchor.x, y: anchor.y - 6, 'font-size': 11, fill: '#8a4b08' })
    tag.textContent = `◌ 尖号挂起：待插「${mark.insertText}」，原落点「${mark.ghosts[mark.point.tokenId] ?? '?'}」已消失`
    g.append(tag)
  }
  svg.append(g)
}

function drawLink(svg: SVGSVGElement, container: HTMLElement, state: AppState, mark: Extract<Mark, { type: 'link' }>): void {
  const fLive = isPointLive(state, mark.from)
  const tLive = isPointLive(state, mark.to)
  const g = el('g')
  g.setAttribute('data-mark-id', mark.id)
  g.style.cursor = 'pointer'

  const nodeOf = (blockId: string, tokenId: string) => tokenEl(blockId, tokenId)
  const fromNode = fLive ? nodeOf(mark.from.blockId, mark.from.tokenId) : null
  const toNode = tLive ? nodeOf(mark.to.blockId, mark.to.tokenId) : null

  if (fromNode && toNode) {
    const r1 = rectOf(fromNode, container)
    const r2 = rectOf(toNode, container)
    const x1 = r1.left + r1.width / 2
    const y1 = r1.top - 3
    const x2 = r2.left + r2.width / 2
    const y2 = r2.top - 3
    const dx = Math.max(40, Math.abs(x2 - x1) / 2)
    const path = el('path')
    setAttrs(path, {
      d: `M ${x1} ${y1} C ${x1} ${y1 - dx}, ${x2} ${y2 - dx}, ${x2} ${y2}`,
      fill: 'none', stroke: '#7d3c98', 'stroke-width': 1.8, 'stroke-dasharray': '6 4',
    })
    const dot1 = el('circle')
    setAttrs(dot1, { cx: x1, cy: y1, r: 3.2, fill: '#7d3c98' })
    const arrow = el('path')
    setAttrs(arrow, { d: `M ${x2 - 5} ${y2 - 6} L ${x2} ${y2} L ${x2 + 5} ${y2 - 6}`, fill: 'none', stroke: '#7d3c98', 'stroke-width': 1.8 })
    g.append(path, dot1, arrow)
  } else {
    const block = state.blocks.find((b) => b.id === (fromNode ? mark.to.blockId : mark.from.blockId))
    const anchor = lastKnownAnchor(container, block)
    const tag = el('text')
    const ghost = mark.ghosts[mark.from.tokenId] ?? mark.ghosts[mark.to.tokenId] ?? '?'
    setAttrs(tag, { x: anchor.x, y: anchor.y - 6, 'font-size': 11, fill: '#8a4b08' })
    tag.textContent = `◌ 连线一端缺失「${ghost}」，半条连线挂起`
    g.append(tag)
  }
  svg.append(g)
}

export function renderOverlay(svg: SVGSVGElement, container: HTMLElement, state: AppState): void {
  svg.innerHTML = ''
  const cRect = container.getBoundingClientRect()
  setAttrs(svg, { width: cRect.width, height: cRect.height, viewBox: `0 0 ${cRect.width} ${cRect.height}` })

  for (const mark of state.marks) {
    if (mark.type === 'strike') drawStrike(svg, container, state, mark)
    else if (mark.type === 'caret') drawCaret(svg, container, state, mark)
    else drawLink(svg, container, state, mark)
  }

  svg.querySelectorAll<SVGElement>('[data-mark-id]').forEach((node) => {
    node.addEventListener('click', () => {
      const id = node.getAttribute('data-mark-id')
      if (id) {
        state.selectedMarkId = id
        document.dispatchEvent(new CustomEvent('select-mark', { detail: id }))
      }
    })
  })
}
