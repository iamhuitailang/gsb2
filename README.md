# 讲义打印预览 · 手工分页工作台

纯原生 ES Module 实现的网页应用，**零构建、零 npm 依赖**。解决“屏幕上刚好的题目，打印时在纸页中间断成两半”的问题：在真实纸张几何下预览分页，用保留规则与手工分页控制断点，并在导出打印视图前校验内容不缺失、不重复。

## 运行

直接用浏览器打开 `index.html` 即可（Chrome / Edge / Safari 现代版本）。也可以起一个静态服务：

```bash
npm run serve        # python3 -m http.server 8080，然后访问 http://localhost:8080
```

## 测试

全部测试不依赖任何 npm 包；E2E 使用本机 Chrome 的 DevTools Protocol（Node ≥ 18 自带全局 `WebSocket`）。

```bash
npm test             # 引擎单测 + 调度器单测 + 无头 Chrome 端到端
npm run test:unit    # 仅纯逻辑单测（12 + 4 个）
npm run test:e2e     # 仅端到端（18 个，自动拉起/关闭本机 Chrome）
npm run screenshot   # 生成工作台与打印视图截图到 /tmp
```

## 五项需求的实现位置

| 需求 | 实现 |
| --- | --- |
| **1. 纸张/页边距切换、页边线、段落占用、每页内容归属** | `src/engine/paper.js` 几何换算（mm→CSS px）；`src/ui/preview.js` 绘制页边线、占用百分比、每块 `id · 高度 · 页码` 标注；`layout.pages[].items` 给出每页块归属 |
| **2. 与下段同页保留、放不下时说明哪条规则无法兼顾** | `src/engine/layout.js` 沿 `keepWithNext` 链合并保留组，页底放不下整组换页；超单页报 `keep-overflow`（含起止块与超高数值），与强制分页冲突报 `keep-conflict`，诊断面板 `src/ui/app.js#renderConflicts` 可一键定位 |
| **3. 拖分割线挪段、后续页重排、重排不影响焦点** | 块下沿 `.split-handle` 指针拖动 → 落地一条强制分页 → 全量重排；`src/engine/scheduler.js` token 化可取消调度 + 每块测量后宏任务让步；预览按块 id 键控复用 DOM，不重建焦点元素（E2E 3.2 在连续重排中断言 `activeElement` 不变） |
| **4. 强制分页/撤销、跨纸张保留意图、失效分页位置与原因** | 所有编辑意图按块 ID 存于 `src/engine/store.js`，与纸张/页码解耦；`Ctrl/⌘+Z` 与撤销按钮走同一历史栈；锚点块消失报 `break-stale`，与自然分页重合/文档末尾报 `break-redundant`，均给出块 id 与原因 |
| **5. 孤立标题样例、规则解决、打印导出、同段不缺不重** | `src/engine/sample.js` 的 `h-sec3` 默认关闭保留且被精确推到页尾（带“孤立标题演示点”标注），打开「与下段同页」即修复；`src/ui/print.js` 导出带 `@page` 规则的打印窗口，导出前后各跑一次 `verifyIntegrity`，窗口内自检脚本逐块核对出现次数与顺序 |

## 架构

```
src/
  engine/
    layout.js     纯函数分页引擎（无 DOM 依赖，Node 可直接单测）
    paper.js      纸张尺寸、页边距预设、mm/px 几何
    sample.js     内置讲义样例（短文 + 2 个 SVG 图框 + 3 道小测题，含孤立标题与超长保留组）
    scheduler.js  可取消的分块异步重排调度，宏任务让步，不抢焦点
    store.js      状态 + 撤销栈；编辑意图全部按块 ID 存储
  ui/
    measure.js    屏幕外测量宿主：宽度锁定为正文区宽度，保证换行与真实纸面一致
    blocks.js     块 DOM 渲染（预览/测量/打印三处复用，排版一致）
    preview.js    纸张堆栈、页边线、块定位、工具条、拖线手柄、分页标记
    print.js      打印窗口导出 + 完整性自检
    app.js        主控制器：控件、重排流水线、诊断、拖线、撤销
tests/
  layout.test.js      分页引擎 12 个单测
  scheduler.test.js   调度器取消/让步 4 个单测
  e2e.test.js         无头 Chrome 18 个端到端（含视觉重叠回归断言）
  cdp.js              零依赖 CDP 客户端
```

### 分页引擎的冲突分类

- `keep-overflow`：保留组总高超过单页可用高度，规则物理上无法满足
- `keep-conflict`：强制分页切开保留组——显式分页优先，保留让位并说明
- `break-stale`：分页引用的块已不存在（意图保留、无法定位）
- `break-redundant`：分页落在自然分页点或文档末尾，没有实际效果
- `block-overflow`：单个块自身高于整页，只能溢出显示

任何冲突都不影响内容完整性：`verifyIntegrity` 始终校验每个块在所有页面中恰好出现一次且顺序与源文档一致，打印窗口顶部展示自检结论，失败时阻止打印。

## 操作提示

- 悬停任意段落显示工具条：切换「🔗 与下段同页」或「✂ 强制分页」。
- 拖动段落下沿的分割线手柄（或页间分界）可把下一段起挪到新页，`Esc` 取消拖动。
- 左侧「规则诊断」每条都有“在预览中定位”，点击会滚动并高亮对应块。
- 切换纸张/方向/页边距后，分页与保留意图按块 ID 自动复用；失效项进诊断面板。
