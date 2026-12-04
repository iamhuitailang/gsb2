import { store } from '../src/store.ts'
import { deleteFirstOccurrence, extendFirstLine } from '../src/operations.ts'
import { pasteFragment } from '../src/paste.ts'
import { buildProofHtml } from '../src/exporter.ts'
import { writeFileSync } from 'node:fs'

extendFirstLine('blockA')
deleteFirstOccurrence('blockA', '春天')
pasteFragment('blockA', 'dangle')
const html = buildProofHtml(store.state)
writeFileSync('tmp/proof-sample.html', html)
const must = ['校订校样', '甲段', '乙段', '溪水', '已消失锚点原文', '春天', '锚点缺失', '粘贴转移', '挂起']
const missing = must.filter((s) => !html.includes(s))
console.log(missing.length ? `缺少：${missing.join('、')}` : '校样内容完整：正文 + 原标注 + 幽灵原文 + 生命周期都在')
console.log(`HTML 大小：${html.length} 字符；标记数 ${store.state.marks.length}`)
