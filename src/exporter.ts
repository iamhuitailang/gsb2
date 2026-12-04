// 导出校样：一份自包含 HTML（保留正文与原标注，含幽灵锚点原文）和一份机器可读 JSON。

import type { AppState, Mark } from './types'
import { anchorChips, MARK_TYPE_LABEL, markStatus, STATUS_LABEL } from './anchors'

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string)
}

function markRows(state: AppState): string {
  return state.marks
    .map((m) => {
      const chips = anchorChips(state, m)
        .map((c) => `<li>${escapeHtml(c.role)}：${escapeHtml(c.label)}</li>`)
        .join('')
      const extra =
        m.type === 'caret'
          ? `<li>拟插入文字：「${escapeHtml(m.insertText)}」</li>`
          : ''
      const ghosts = Object.entries(m.ghosts)
        .map(([, text]) => `<li>已消失锚点原文：「${escapeHtml(text)}」（原标注保留，未自动改指）</li>`)
        .join('')
      const history = m.history
        .map((h) => `<li>${new Date(h.at).toLocaleString('zh-CN')} · ${escapeHtml(h.action)}：${escapeHtml(h.detail)}</li>`)
        .join('')
      return `
      <section class="mark">
        <h3>${escapeHtml(MARK_TYPE_LABEL[m.type])} · ${escapeHtml(STATUS_LABEL[markStatus(state, m)])}</h3>
        <p>${escapeHtml(m.note)}</p>
        <ul>${chips}${extra}${ghosts}${history}</ul>
      </section>`
    })
    .join('')
}

function blockHtml(state: AppState): string {
  return state.blocks
    .map((b) => {
      const words = b.tokens.map((tk) => escapeHtml(tk.text)).join(' ')
      const mode = b.breakMode === 'narrow' ? '窄栏断行' : '自然流动'
      const breaks = b.breaks.length ? b.breaks.join('、') : '无'
      return `
      <section class="block">
        <h2>${escapeHtml(b.title)}（${mode}；断行点：${escapeHtml(breaks)}）</h2>
        <p class="body">${words}</p>
      </section>`
    })
    .join('')
}

export function buildProofHtml(state: AppState): string {
  const now = new Date().toLocaleString('zh-CN')
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>校样导出 · ${now}</title>
<style>
  body { font-family: "Songti SC", "SimSun", serif; max-width: 820px; margin: 32px auto; color: #1f2933; line-height: 1.8; padding: 0 16px; }
  h1 { font-size: 22px; } h2 { font-size: 17px; margin: 20px 0 6px; } h3 { font-size: 15px; margin: 14px 0 4px; }
  .meta { color: #667; font-size: 13px; }
  .body { background: #f7f5f0; padding: 12px 14px; border-left: 3px solid #8a6d3b; }
  .mark { border: 1px solid #d8d2c4; border-radius: 6px; padding: 8px 14px; margin: 10px 0; background: #fffdf8; }
  ul { margin: 4px 0; padding-left: 20px; }
</style>
</head>
<body>
  <h1>校订校样（保留正文与原标注）</h1>
  <p class="meta">导出时间：${now} ｜ 共 ${state.marks.length} 条校订关系 ｜ 锚点基于稳定 token 身份，非像素位置</p>
  ${blockHtml(state)}
  <h2>原标注清单</h2>
  ${markRows(state)}
</body>
</html>`
}

export function download(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function exportProofHtml(state: AppState): void {
  download(`校样-${Date.now()}.html`, buildProofHtml(state), 'text/html')
}

export function exportJson(state: AppState): void {
  const payload = {
    exportedAt: new Date().toISOString(),
    blocks: state.blocks,
    marks: state.marks,
  }
  download(`校样-${Date.now()}.json`, JSON.stringify(payload, null, 2), 'application/json')
}

export function marksSummary(state: AppState, marks: Mark[] = state.marks): string {
  return marks.map((m) => `${MARK_TYPE_LABEL[m.type]}「${m.note}」= ${STATUS_LABEL[markStatus(state, m)]}`).join('\n')
}
