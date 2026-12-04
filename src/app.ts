// 应用渲染：token DOM + SVG 覆盖层 + 侧栏面板。store 是唯一事实来源。

import './styles.css'
import { store } from './store'
import type { AppState, ExternalPolicy, Mark } from './types'
import { anchorChips, MARK_TYPE_LABEL, markStatus, ordinalOf, sameTextCount, STATUS_LABEL } from './anchors'
import { deriveWarnings, marksOnToken, visualLines } from './warnings'
import {
  candidatesForGhost, deleteFirstOccurrence, deleteToken, dropMark, extendFirstLine,
  insertTokenAfter, reanchor, setBreakMode,
} from './operations'
import { CLIPBOARD_FRAGMENT, externalRefs, pasteFragment, policyLabel } from './paste'
import { exportJson, exportProofHtml } from './exporter'
import { renderOverlay } from './overlay'

let fontSize = 16
let menuTokenKey: string | null = null
let pasteOpen = false
let pastePolicy: ExternalPolicy = 'dangle'
let pasteTarget = 'blockA'

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

function onSelectMark(id: string): void {
  store.selectMark(id)
}

document.addEventListener('select-mark', (e) => {
  const id = (e as CustomEvent<string>).detail
  onSelectMark(id)
})

// ---------- 工具栏 ----------

function renderToolbar(root: HTMLElement): void {
  const bar = h('header', 'topbar')
  bar.innerHTML = `
    <h1>校订符号试排页 · 锚点跟随</h1>
    <div class="group">
      <button id="btn-smaller">A−</button>
      <span id="font-size-label">${fontSize}px</span>
      <button id="btn-bigger">A+</button>
    </div>
    <div class="group">
      <button id="btn-narrow-all">全部窄栏</button>
      <button id="btn-flow-all">全部自然流动</button>
    </div>
    <div class="group">
      <button class="step" id="btn-step1">①加长首行</button>
      <button class="step" id="btn-step2">②删第一处『春天』</button>
      <button class="step" id="btn-step3">③粘贴半段…</button>
    </div>
    <div class="group">
      <button id="btn-export-html">导出校样 HTML</button>
      <button id="btn-export-json">导出 JSON</button>
      <button id="btn-reset">重置样例</button>
    </div>`
  root.append(bar)

  bar.querySelector<HTMLButtonElement>('#btn-smaller')!.onclick = () => { fontSize = Math.max(11, fontSize - 1); scheduleRender() }
  bar.querySelector<HTMLButtonElement>('#btn-bigger')!.onclick = () => { fontSize = Math.min(28, fontSize + 1); scheduleRender() }
  bar.querySelector<HTMLButtonElement>('#btn-narrow-all')!.onclick = () => {
    store.update((s) => s.blocks.forEach((b) => setBreakMode(b.id, 'narrow')))
  }
  bar.querySelector<HTMLButtonElement>('#btn-flow-all')!.onclick = () => {
    store.update((s) => s.blocks.forEach((b) => setBreakMode(b.id, 'flow')))
  }
  bar.querySelector<HTMLButtonElement>('#btn-step1')!.onclick = () => extendFirstLine('blockA')
  bar.querySelector<HTMLButtonElement>('#btn-step2')!.onclick = () => deleteFirstOccurrence('blockA', '春天')
  bar.querySelector<HTMLButtonElement>('#btn-step3')!.onclick = () => { pasteOpen = true; scheduleRender() }
  bar.querySelector<HTMLButtonElement>('#btn-export-html')!.onclick = () => exportProofHtml(store.state)
  bar.querySelector<HTMLButtonElement>('#btn-export-json')!.onclick = () => exportJson(store.state)
  bar.querySelector<HTMLButtonElement>('#btn-reset')!.onclick = () => {
    fontSize = 16
    menuTokenKey = null
    pasteOpen = false
    store.reset()
  }
}

// ---------- 正文与 token ----------

function typeBadge(m: Mark): string {
  return m.type === 'strike' ? 'strike' : m.type === 'caret' ? 'caret' : 'link'
}

function renderBlock(state: AppState, blockId: string): HTMLElement {
  const block = state.blocks.find((b) => b.id === blockId)!
  const box = h('div', 'block')
  box.dataset.blockId = block.id

  const head = h('div', 'block-head')
  head.innerHTML = `<strong>${block.title}</strong>`
  const modeBtn = h('button', '', block.breakMode === 'narrow' ? '切到自然流动' : '切到窄栏断行')
  modeBtn.onclick = () => setBreakMode(block.id, block.breakMode === 'narrow' ? 'flow' : 'narrow')
  const modeText = h('span', '', `模式：${block.breakMode === 'narrow' ? '窄栏（硬断行）' : '自然流动'} ｜ 断行点：${block.breaks.join('、') || '无'}`)
  head.append(modeText, modeBtn)
  box.append(head)

  const lines = visualLines(block)
  lines.forEach((line) => {
    const lineEl = h('div', 'line')
    line.tokens.forEach((tk) => {
      const idx = block.tokens.indexOf(tk)
      const node = h('span', 'token')
      node.dataset.tokenId = tk.id
      node.dataset.blockId = block.id
      node.style.fontSize = `${fontSize}px`
      const ord = ordinalOf(block, tk.id)
      const total = sameTextCount(block, tk.text)
      node.title = total > 1 ? `『${tk.text}』段内第 ${ord}/${total} 次出现 · id=${tk.id}` : `id=${tk.id}`
      node.append(document.createTextNode(tk.text))
      const related = marksOnToken(state, block.id, tk.id)
      const seen = new Set<string>()
      for (const m of related) {
        if (seen.has(m.type)) continue
        seen.add(m.type)
        const dot = h('span', `dot ${typeBadge(m)}`)
        dot.title = MARK_TYPE_LABEL[m.type]
        node.append(dot)
      }
      if (state.selectedMarkId && related.some((m) => m.id === state.selectedMarkId)) {
        node.classList.add('selected')
      }
      node.onclick = (ev) => {
        ev.stopPropagation()
        menuTokenKey = `${block.id}:${idx}`
        scheduleRender()
      }
      lineEl.append(node)
    })
    box.append(lineEl)
  })

  return box
}

function renderTokenMenu(state: AppState): HTMLElement | null {
  if (!menuTokenKey) return null
  const [blockId, idxStr] = menuTokenKey.split(':')
  const block = state.blocks.find((b) => b.id === blockId)
  const idx = Number(idxStr)
  if (!block || !block.tokens[idx]) { menuTokenKey = null; return null }
  const tk = block.tokens[idx]
  const ord = ordinalOf(block, tk.id)
  const total = sameTextCount(block, tk.text)

  const menu = h('div', 'token-menu')
  menu.innerHTML = `<button class="close">×</button><h4>『${tk.text}』${total > 1 ? `· 段内第 ${ord}/${total} 次出现` : ''}</h4>
    <div style="font-size:11px;color:#6b7681">稳定 id：${tk.id}</div>`

  const row1 = h('div', 'row')
  const input = document.createElement('input')
  input.placeholder = '在该词后插入…'
  const insBtn = h('button', '', '插入')
  insBtn.onclick = () => { insertTokenAfter(block.id, tk.id, input.value); menuTokenKey = null }
  row1.append(input, insBtn)

  const row2 = h('div', 'row')
  const delBtn = h('button', 'danger', '删除该词')
  delBtn.onclick = () => { deleteToken(block.id, tk.id); menuTokenKey = null }
  const closeBtn = h('button', '', '收起')
  closeBtn.onclick = () => { menuTokenKey = null }
  row2.append(delBtn, closeBtn)
  menu.append(row1, row2)

  const related = marksOnToken(state, block.id, tk.id)
  if (related.length) {
    const list = h('div', 'marks')
    list.append(h('div', '', '点击核对对应关系：'))
    for (const m of related) {
      const b = h('button', '', `→ ${MARK_TYPE_LABEL[m.type]}：${m.note}`)
      b.onclick = (ev) => { ev.stopPropagation(); onSelectMark(m.id) }
      list.append(b)
    }
    menu.append(list)
  }

  menu.querySelector('.close')!.addEventListener('click', () => { menuTokenKey = null; scheduleRender() })
  return menu
}

// ---------- 侧栏：标记卡片 ----------

function renderMarkCard(state: AppState, mark: Mark): HTMLElement {
  const status = markStatus(state, mark)
  const card = h('div', `mark-card${state.selectedMarkId === mark.id ? ' selected' : ''}`)
  const title = h('div', 'title')
  title.append(h('span', '', MARK_TYPE_LABEL[mark.type]))
  title.append(h('span', `badge ${status}`, STATUS_LABEL[status]))
  card.append(title)
  card.append(h('div', 'note', mark.note))

  const chips = h('div', 'chips')
  for (const c of anchorChips(state, mark)) {
    const chip = h('span', `chip${c.tokenId ? '' : ' ghost'}`, `${c.role}：${c.label}`)
    if (c.tokenId) {
      chip.style.cursor = 'pointer'
      chip.onclick = () => onSelectMark(mark.id)
    }
    chips.append(chip)
  }
  if (mark.type === 'caret') {
    chips.append(h('span', 'chip', `拟插「${mark.insertText}」`))
  }
  card.append(chips)

  // 缺失锚点的显式处理：只提供同名词候选，绝不自动跳
  const ghostSpecs = candidatesForGhost(mark.id)
  for (const spec of ghostSpecs) {
    const block = state.blocks.find((b) => b.id === spec.blockId)
    const candidates = block ? block.tokens.filter((tk) => tk.text === spec.text) : []
    const wrap = h('div', 'actions')
    wrap.append(h('span', '', `重指定「${spec.text}」：`))
    const sel = document.createElement('select')
    sel.innerHTML = '<option value="">— 不自动选择 —</option>'
    candidates.forEach((tk) => {
      const o = document.createElement('option')
      o.value = tk.id
      o.textContent = `『${tk.text}』第${ordinalOf(block!, tk.id)}次出现 (id ${tk.id})`
      sel.append(o)
    })
    const apply = h('button', '', '应用')
    apply.onclick = () => {
      if (sel.value) reanchor(mark.id, spec.part, sel.value)
    }
    wrap.append(sel, apply)
    card.append(wrap)
  }

  const actions = h('div', 'actions')
  const locate = h('button', '', '在正文中定位')
  locate.onclick = () => {
    onSelectMark(mark.id)
    const first = anchorChips(state, mark).find((c) => c.tokenId)
    if (first?.tokenId) {
      document.querySelector<HTMLElement>(`[data-token-id="${first.tokenId}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }
  const drop = h('button', 'danger', '丢弃此标记')
  drop.onclick = () => dropMark(mark.id)
  actions.append(locate, drop)
  card.append(actions)

  const hist = h('ol', 'history')
  mark.history.slice().reverse().forEach((entry) => {
    hist.append(h('li', '', `${new Date(entry.at).toLocaleTimeString('zh-CN')} ${entry.action}：${entry.detail}`))
  })
  card.append(hist)

  card.onclick = (ev) => {
    if ((ev.target as HTMLElement).tagName !== 'BUTTON' && (ev.target as HTMLElement).tagName !== 'SELECT' && (ev.target as HTMLElement).tagName !== 'OPTION') {
      onSelectMark(mark.id)
    }
  }
  return card
}

// ---------- 侧栏：待处理提示 / 追踪 / 剪贴板 ----------

function renderWarningsPanel(state: AppState, parent: HTMLElement): void {
  const panel = h('div', 'panel')
  panel.append(h('h2', '', `待处理提示（${deriveWarnings(state).length}）`))
  const warnings = deriveWarnings(state)
  if (!warnings.length) panel.append(h('div', '', '暂无悬挂标记。'))
  for (const w of warnings) {
    const item = h('div', 'warn-item', w.message)
    item.onclick = () => onSelectMark(w.markId)
    panel.append(item)
  }
  parent.append(panel)
}

function renderTracePanel(state: AppState, parent: HTMLElement): void {
  const panel = h('div', 'panel')
  panel.append(h('h2', '', '标记追踪日志'))
  const box = h('div', 'trace')
  state.traces.forEach((t) => {
    const row = h('div', 't')
    row.append(h('time', '', new Date(t.at).toLocaleTimeString('zh-CN')))
    row.append(h('span', `lv-${t.level}`, `[${MARK_TYPE_LABEL[t.markType]}] ${t.message}`))
    box.append(row)
  })
  panel.append(box)
  parent.append(panel)
}

function renderClipboardPanel(parent: HTMLElement): void {
  const panel = h('div', 'panel')
  panel.append(h('h2', '', '剪贴板：带校订片段'))
  const card = h('div', 'clipboard-card')
  card.append(h('div', '', CLIPBOARD_FRAGMENT.label))
  card.append(h('div', 'preview', CLIPBOARD_FRAGMENT.tokens.map((x, i) => `${i + 1}.${x}`).join(' ')))
  const ext = externalRefs(CLIPBOARD_FRAGMENT)
  card.append(h('div', 'meta', `内含 ${CLIPBOARD_FRAGMENT.marks.length} 条校订；其中 ${ext.length} 条引用片段外（原文：${ext.map((e) => `「${e.externalText}」`).join('、')}），粘贴时必须选择处理方式。`))
  const btn = h('button', '', '粘贴到甲段末尾…')
  btn.onclick = () => { pasteOpen = true; scheduleRender() }
  card.append(btn)
  panel.append(card)
  parent.append(panel)
}

// ---------- 粘贴弹窗 ----------

function renderPasteModal(): HTMLElement {
  const mask = h('div', 'modal-mask')
  const modal = h('div', 'modal')
  modal.append(h('h2', '', '粘贴带校订片段'))

  const preview = h('div', 'frag-preview')
  preview.append(h('div', '', `片段正文：${CLIPBOARD_FRAGMENT.tokens.join(' ')}`))
  CLIPBOARD_FRAGMENT.marks.forEach((m, i) => {
    const desc = m.type === 'caret'
      ? `${i + 1}. 尖号：${m.note}`
      : m.type === 'strike'
        ? `${i + 1}. 删除线：${m.note}`
        : `${i + 1}. 连线：${m.note}`
    preview.append(h('div', '', desc))
  })
  modal.append(preview)

  const targetRow = h('div', 'ext')
  targetRow.append(h('div', '', '粘贴目标：'))
  const targetSel = document.createElement('select')
  store.state.blocks.forEach((b) => {
    const o = document.createElement('option')
    o.value = b.id
    o.textContent = b.title
    if (b.id === pasteTarget) o.selected = true
    targetSel.append(o)
  })
  targetSel.onchange = () => { pasteTarget = targetSel.value }
  targetRow.append(targetSel)
  modal.append(targetRow)

  const exts = externalRefs(CLIPBOARD_FRAGMENT)
  for (const ex of exts) {
    const box = h('div', 'ext')
    box.append(h('div', '', `片段外引用：指向片段之外的「${ex.externalText}」。请选择处理方式（不会默默指错）：`))
    const opts: [ExternalPolicy, string][] = [
      ['dangle', '挂起为待处理（保留原文，不猜指）— 推荐'],
      ['reanchor', '在目标段按同名词重新指定（取第一个同名词，仍可事后改）'],
      ['drop', '丢弃这一条外部引用'],
    ]
    opts.forEach(([val, label]) => {
      const lab = document.createElement('label')
      lab.className = 'opt'
      const radio = document.createElement('input')
      radio.type = 'radio'
      radio.name = 'ext-policy'
      radio.checked = pastePolicy === val
      radio.onchange = () => { pastePolicy = val }
      lab.append(radio, document.createTextNode(label))
      box.append(lab)
    })
    modal.append(box)
  }

  const footer = h('div', 'footer')
  const cancel = h('button', '', '取消')
  cancel.onclick = () => { pasteOpen = false; scheduleRender() }
  const ok = h('button', 'primary', `按「${policyLabel(pastePolicy)}」粘贴`)
  ok.onclick = () => {
    const res = pasteFragment(pasteTarget, pastePolicy)
    pasteOpen = false
    store.selectMark(null)
    // eslint-disable-next-line no-alert
    alert(`粘贴完成：新增 ${res.appended} 个词、${res.createdMarks} 条校订。外部引用处理＝${policyLabel(pastePolicy)}，可在追踪日志与待处理提示中核对。`)
    scheduleRender()
  }
  footer.append(cancel, ok)
  modal.append(footer)
  mask.append(modal)
  mask.onclick = (e) => { if (e.target === mask) { pasteOpen = false; scheduleRender() } }
  return mask
}

// ---------- 根渲染 ----------

let rafPending = false
function scheduleRender(): void {
  if (rafPending) return
  rafPending = true
  requestAnimationFrame(() => {
    rafPending = false
    render()
  })
}

function render(): void {
  const state = store.state
  const root = document.getElementById('app')!
  root.innerHTML = ''
  renderToolbar(root)

  const layout = h('div', 'layout')
  const stage = h('div', `stage${state.blocks.some((b) => b.breakMode === 'narrow') ? ' narrow' : ''}`)
  const stageInner = h('div', 'stage-inner')
  stageInner.style.position = 'relative'
  state.blocks.forEach((b) => stageInner.append(renderBlock(state, b.id)))
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg') as SVGSVGElement
  svg.id = 'overlay'
  stageInner.append(svg)
  stage.append(stageInner)

  const side = h('div', 'side')
  const marksPanel = h('div', 'panel')
  marksPanel.append(h('h2', '', `校订关系（${state.marks.length}）· 点击卡片核对`))
  state.marks.forEach((m) => marksPanel.append(renderMarkCard(state, m)))
  side.append(marksPanel)
  renderWarningsPanel(state, side)
  renderClipboardPanel(side)
  renderTracePanel(state, side)

  layout.append(stage, side)
  root.append(layout)

  if (pasteOpen) root.append(renderPasteModal())

  const menu = renderTokenMenu(state)
  document.body.querySelectorAll('.token-menu').forEach((n) => n.remove())
  if (menu) {
    document.body.append(menu)
    const [blockId, idxStr] = menuTokenKey!.split(':')
    const anchor = document.querySelector<HTMLElement>(`[data-block-id="${blockId}"] [data-token-id]`)
    const target = document.querySelectorAll<HTMLElement>(`[data-block-id="${blockId}"] .token`)[Number(idxStr)]
    const ar = (target ?? anchor)?.getBoundingClientRect()
    if (ar) {
      menu.style.left = `${Math.min(window.innerWidth - 260, ar.left + window.scrollX + 10)}px`
      menu.style.top = `${ar.bottom + window.scrollY + 6}px`
    }
  }

  // 字体变化后等布局完成再按新几何画笔迹
  requestAnimationFrame(() => renderOverlay(svg, stageInner, state))
}

// 窗口尺寸、字体加载完成都要重画
window.addEventListener('resize', () => scheduleRender())
if (document.fonts) document.fonts.ready.then(() => scheduleRender())

store.subscribe(() => scheduleRender())

// 关闭菜单点空白（token 自身的点击已 stopPropagation，不会走到这里）
document.addEventListener('click', (e) => {
  if (menuTokenKey && !(e.target as HTMLElement).closest('.token-menu') && !(e.target as HTMLElement).closest('.token')) {
    menuTokenKey = null
    scheduleRender()
  }
})

// token 点击里已 stopPropagation；菜单打开瞬间同一事件不会误关。

// 可选 URL 参数，便于核对固定流程：?demo=extend|delete|paste-dangle|paste-reanchor|paste-drop&font=20&mode=flow
;(function applyUrlParams(): void {
  const params = new URLSearchParams(window.location.search)
  const font = Number(params.get('font'))
  if (font >= 11 && font <= 28) fontSize = font
  if (params.get('mode') === 'flow') {
    store.update((s) => s.blocks.forEach((b) => setBreakMode(b.id, 'flow')))
  }
  const demo = params.get('demo')
  if (demo === 'extend' || demo === 'delete' || demo === 'paste-dangle' || demo === 'paste-reanchor' || demo === 'paste-drop') {
    extendFirstLine('blockA')
    if (demo !== 'extend') {
      deleteFirstOccurrence('blockA', '春天')
      if (demo.startsWith('paste-')) {
        const policy = demo === 'paste-dangle' ? 'dangle' : demo === 'paste-drop' ? 'drop' : 'reanchor'
        pasteFragment('blockA', policy)
      }
    }
  }
})()

render()
