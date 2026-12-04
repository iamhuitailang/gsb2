// DOM 冒烟测试：在 jsdom 里挂载真实应用，验证渲染与交互路径不崩。
import './dom-prelude.ts'
import assert from 'node:assert/strict'
import { store } from '../src/store.ts'
import { markStatus } from '../src/anchors.ts'
import { renderOverlay } from '../src/overlay.ts'

let pass = 0
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  await fn()
  pass += 1
  console.log(`  ✓ ${name}`)
}
const dom = (globalThis as unknown as { document: Document }).document
// 应用渲染走 rAF，覆盖层在渲染完成后再排一帧 rAF，所以等到第二轮
const raf = (): Promise<void> => new Promise((r) => setTimeout(r, 30))
const settle = async (): Promise<void> => { await raf(); await raf() }
const click = async (sel: string): Promise<void> => {
  dom.querySelector<HTMLElement>(sel)!.click()
  await settle()
}

await import('../src/app.ts')
await settle()

await check('应用挂载：工具栏、两个正文块、侧栏面板都渲染出来', () => {
  assert.ok(dom.querySelector('.topbar'))
  assert.equal(dom.querySelectorAll('.block').length, 2)
  const tokensA = dom.querySelectorAll('[data-block-id="blockA"] .token')
  assert.equal(tokensA.length, store.getBlock('blockA')!.tokens.length)
  assert.ok(dom.querySelector('.side .panel'))
})

await check('SVG 覆盖层为每条标记生成可点击笔迹组', () => {
  const groups = dom.querySelectorAll('#overlay [data-mark-id]')
  // 删除线窄栏跨行至少拆成 2 段，加上尖号×2、连线，组数 >= marks 数
  assert.ok(groups.length >= store.state.marks.length)
})

await check('点击正文词弹出操作菜单，显示稳定 id 与同名词次序', async () => {
  dom.querySelector<HTMLElement>('[data-block-id="blockA"] .token')!.click()
  await settle()
  const menu = dom.querySelector<HTMLElement>('.token-menu')
  assert.ok(menu, `菜单未渲染；body 末尾片段：${dom.body.innerHTML.slice(-300)}`)
  assert.ok(menu.textContent!.includes('稳定 id：t1'))
  assert.ok(menu.textContent!.includes('段内第 1/2 次出现'))
})

await check('菜单里删除该词 → 模型更新、覆盖层可重画不抛错', async () => {
  const delBtn = [...dom.querySelectorAll<HTMLElement>('.token-menu button')].find((b) => b.textContent === '删除该词')!
  delBtn.click()
  await settle()
  assert.equal(dom.querySelector('.token-menu'), null)
  const svg = dom.querySelector<SVGSVGElement>('#overlay')!
  const inner = dom.querySelector<HTMLElement>('.stage-inner')!
  assert.doesNotThrow(() => renderOverlay(svg, inner, store.state))
})

await check('固定流程按钮：加长首行 → 删第一处春天，尖号变 lost 且未跳指', async () => {
  await click('#btn-step1')
  await click('#btn-step2')
  const caret = store.getMark('m-caret-a')!
  assert.equal(markStatus(store.state, caret), 'lost')
  // 待处理面板出现挂起项
  assert.ok([...dom.querySelectorAll('.warn-item')].some((w) => w.textContent!.includes('尖号')))
})

await check('粘贴弹窗打开：外部引用必须三选一，默认挂起', async () => {
  await click('#btn-step3')
  const modal = dom.querySelector<HTMLElement>('.modal')
  assert.ok(modal)
  assert.ok(modal.textContent!.includes('片段外引用'))
  const radios = modal.querySelectorAll<HTMLInputElement>('input[type=radio]')
  assert.equal(radios.length, 3)
  assert.equal(radios[0].checked, true)
})

await check('确认粘贴：新增 6 个词、3 条标记，弹窗关闭', async () => {
  const tokensBefore = store.getBlock('blockA')!.tokens.length
  const marksBefore = store.state.marks.length
  const ok = [...dom.querySelectorAll<HTMLElement>('.modal .footer button')].find((b) => b.textContent!.includes('粘贴'))!
  ok.click()
  await settle()
  assert.equal(dom.querySelector('.modal'), null)
  assert.equal(store.getBlock('blockA')!.tokens.length, tokensBefore + 6)
  assert.equal(store.state.marks.length, marksBefore + 3)
})

await check('字号 A+ 后重渲染，每条标记都仍有可点击笔迹/提示组', async () => {
  await click('#btn-bigger')
  const ids = new Set(
    [...dom.querySelectorAll('#overlay [data-mark-id]')].map((g) => g.getAttribute('data-mark-id')),
  )
  for (const m of store.state.marks) assert.ok(ids.has(m.id), `标记 ${m.id} 缺少覆盖层组`)
})

await check('重置样例恢复初始 4 条标记、16+15 个词', async () => {
  await click('#btn-reset')
  assert.equal(store.state.marks.length, 4)
  assert.equal(store.getBlock('blockA')!.tokens.length, 16)
  assert.equal(store.getBlock('blockB')!.tokens.length, 15)
})

console.log(`\nDOM 冒烟全部通过：${pass} 项`)
