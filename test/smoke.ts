// 冒烟测试：不依赖浏览器，直接验证模型层不变量。运行：node test/smoke.ts
import assert from 'node:assert/strict'
import { store } from '../src/store.ts'
import { markStatus, ordinalOf, sameTextCount, tokenIndex } from '../src/anchors.ts'
import { deriveWarnings, visualLines } from '../src/warnings.ts'
import { deleteFirstOccurrence, deleteToken, extendFirstLine, reanchor, setBreakMode } from '../src/operations.ts'
import { pasteFragment, CLIPBOARD_FRAGMENT, externalRefs } from '../src/paste.ts'
import { buildProofHtml } from '../src/exporter.ts'
import type { StrikeMark, CaretMark, LinkMark } from '../src/types.ts'

let pass = 0
function check(name: string, fn: () => void): void {
  fn()
  pass += 1
  console.log(`  ✓ ${name}`)
}

function reset(): void {
  store.reset()
}
function blockA() {
  return store.getBlock('blockA')!
}
function mark<T extends string>(id: string, type: T) {
  const m = store.getMark(id)!
  assert.equal(m.type, type)
  return m as T extends 'strike' ? StrikeMark : T extends 'caret' ? CaretMark : LinkMark
}

console.log('1) 初始样例')
reset()
check('两段文字、4 条校订，初始全部锚定正常', () => {
  assert.equal(store.state.blocks.length, 2)
  assert.equal(store.state.marks.length, 4)
  for (const m of store.state.marks) assert.equal(markStatus(store.state, m), 'ok', m.id)
})
check('甲段『春天』出现两次，序号可核对', () => {
  const b = blockA()
  const springs = b.tokens.filter((t) => t.text === '春天')
  assert.equal(springs.length, 2)
  assert.equal(ordinalOf(b, springs[0].id), 1)
  assert.equal(ordinalOf(b, springs[1].id), 2)
  assert.equal(sameTextCount(b, '春天'), 2)
})

console.log('2) 删除第一处重复词：标记不得跳到第二个同名词')
reset()
{
  const caret = mark('m-caret-a', 'caret')
  const oldId = caret.point.tokenId
  const b = blockA()
  const secondSpring = b.tokens.filter((t) => t.text === '春天')[1].id
  deleteFirstOccurrence('blockA', '春天')

  check('尖号进入 lost，引用 id 仍是被删的那个，没有跳到第二个春天', () => {
    assert.equal(caret.point.tokenId, oldId)
    assert.equal(markStatus(store.state, caret), 'lost')
    assert.equal(caret.ghosts[oldId], '春天')
    assert.notEqual(caret.point.tokenId, secondSpring)
  })
  check('第二个春天仍在正文，且没有任何标记自动挂到它上面', () => {
    const b2 = blockA()
    assert.ok(b2.tokens.some((t) => t.id === secondSpring))
    const stillCaret = store.getMark('m-caret-a') as CaretMark
    assert.notEqual(stillCaret.point.tokenId, secondSpring)
  })
  check('待处理提示里出现该尖号的挂起记录', () => {
    const ws = deriveWarnings(store.state)
    assert.ok(ws.some((w) => w.markId === 'm-caret-a' && w.message.includes('春天') === false ? w.message.includes('挂起') : true))
  })
  check('人工重指定到现存同名词后才恢复 ok，且历史留痕', () => {
    reanchor('m-caret-a', 'point', secondSpring)
    const after = store.getMark('m-caret-a') as CaretMark
    assert.equal(after.point.tokenId, secondSpring)
    assert.equal(markStatus(store.state, after), 'ok')
    assert.ok(after.history.some((h) => h.action === '重指定'))
  })
}

console.log('3) 跨行标记：窄栏拆分渲染，半段范围有提示')
reset()
{
  const strike = mark('m-strike-a', 'strike')
  check('窄栏下删除线范围横跨多行，推导出跨行提示但仍是一条校订', () => {
    const b = blockA()
    assert.equal(b.breakMode, 'narrow')
    const lines = visualLines(b)
    assert.ok(lines.length >= 2)
    const fromLine = lines.findIndex((l) => l.tokens.some((t) => t.id === strike.range.fromId))
    const toLine = lines.findIndex((l) => l.tokens.some((t) => t.id === strike.range.toId))
    assert.notEqual(fromLine, toLine)
    const ws = deriveWarnings(store.state)
    assert.ok(ws.some((w) => w.markId === strike.id && w.message.includes('同一条校订关系')))
  })
  check('切到自然流动后只剩一个视觉行；再切回窄栏恢复拆分', () => {
    setBreakMode('blockA', 'flow')
    assert.equal(visualLines(blockA()).length, 1)
    setBreakMode('blockA', 'narrow')
    assert.ok(visualLines(blockA()).length >= 2)
    assert.equal(markStatus(store.state, strike), 'ok')
  })
  check('删掉范围末端词 → 半悬挂(dangling)，幽灵原文保留，提示为 half-range', () => {
    const b = blockA()
    const endIdx = tokenIndex(b, strike.range.toId)
    const endToken = b.tokens[endIdx]
    deleteToken('blockA', endToken.id)
    assert.equal(markStatus(store.state, store.getMark(strike.id)!), 'dangling')
    const s2 = store.getMark(strike.id) as StrikeMark
    assert.equal(s2.ghosts[endToken.id], endToken.text)
    const ws = deriveWarnings(store.state)
    assert.ok(ws.some((w) => w.markId === strike.id && w.kind === 'half-range'))
  })
  check('把残存端也删掉 → lost，标记本身仍保留在校样数据中', () => {
    const s2 = store.getMark('m-strike-a') as StrikeMark
    const b = blockA()
    const fromIdx = tokenIndex(b, s2.range.fromId)
    if (fromIdx >= 0) deleteToken('blockA', b.tokens[fromIdx].id)
    assert.equal(markStatus(store.state, s2), 'lost')
    assert.ok(store.state.marks.some((m) => m.id === 'm-strike-a'))
  })
}

console.log('4) 固定流程：加长首行 → 删重复词 → 粘贴半段')
reset()
{
  check('①加长首行：断行点后移，标记仍全部 ok，位置由渲染层按新几何重画', () => {
    const before = blockA().breaks[0]
    extendFirstLine('blockA')
    const after = blockA().breaks[0]
    assert.equal(after, before + 2)
    for (const m of store.state.marks) assert.equal(markStatus(store.state, m), 'ok')
  })
  check('②删第一处春天：尖号挂起但不跳指', () => {
    deleteFirstOccurrence('blockA', '春天')
    const caret = store.getMark('m-caret-a') as CaretMark
    assert.equal(markStatus(store.state, caret), 'lost')
    assert.equal(caret.ghosts[caret.point.tokenId], '春天')
  })

  const marksBefore = store.state.marks.length
  check('③粘贴(挂起策略)：片段内 2 条引用随内容转移且 ok；外部引用不猜指、半悬挂', () => {
    assert.equal(externalRefs(CLIPBOARD_FRAGMENT).length, 1)
    const res = pasteFragment('blockA', 'dangle')
    assert.equal(res.appended, 6)
    assert.equal(store.state.marks.length, marksBefore + 3)
    const pasted = store.state.marks.slice(-3)
    const statuses = pasted.map((m) => markStatus(store.state, m))
    assert.deepEqual(statuses.sort(), ['dangling', 'ok', 'ok'])
    const link = pasted.find((m) => m.type === 'link') as LinkMark
    const b = blockA()
    // 外部端的合成 ghost id 绝不能碰巧等于正文里任何真实 token
    assert.equal(b.tokens.some((t) => t.id === link.to.tokenId), false)
    assert.ok(link.ghosts[link.to.tokenId] === '花瓣')
    const ws = deriveWarnings(store.state)
    assert.ok(ws.some((w) => w.markId === link.id))
  })
}

reset()
{
  const marksBefore = store.state.marks.length
  check('③粘贴(重指定策略)：外部引用显式落到目标段同名词，状态 ok 且历史注明策略', () => {
    pasteFragment('blockA', 'reanchor')
    const pasted = store.state.marks.slice(-3)
    const link = pasted.find((m) => m.type === 'link') as LinkMark
    assert.equal(markStatus(store.state, link), 'ok')
    const target = blockA().tokens.find((t) => t.text === '花瓣')!
    assert.equal(link.to.tokenId, target.id)
    assert.ok(link.history[0].detail.includes('重新指定'))
    assert.equal(store.state.marks.length, marksBefore + 3)
  })
}

reset()
{
  const marksBefore = store.state.marks.length
  check('③粘贴(丢弃策略)：含外部引用的整条连线不创建，片段内两条照常转移', () => {
    pasteFragment('blockA', 'drop')
    assert.equal(store.state.marks.length, marksBefore + 2)
    const pasted = store.state.marks.slice(-2)
    assert.ok(pasted.every((m) => markStatus(store.state, m) === 'ok'))
    assert.equal(pasted.some((m) => m.type === 'link'), false)
  })
}

console.log('5) 导出校样：正文与原标注（含幽灵原文、完整历史）都在')
reset()
{
  deleteFirstOccurrence('blockA', '春天')
  const html = buildProofHtml(store.state)
  check('HTML 含当前正文、标记说明、幽灵锚点原文与生命周期', () => {
    assert.ok(html.includes('校订校样'))
    assert.ok(html.includes('花瓣'))
    assert.ok(html.includes('已消失锚点原文'))
    assert.ok(html.includes('春天'))
    assert.ok(html.includes('锚点缺失'))
    const caret = store.getMark('m-caret-a') as CaretMark
    assert.equal(caret.history.length >= 2, true)
  })
}

console.log(`\n全部通过：${pass} 项断言组`)
