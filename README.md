# 边批小样铺 · 竖排手抄本边批排版校验

给竖排手抄本排边批的浏览器小样：内置短文生成从右往左的正文列，支持跨列选段锚点、
纸边槽位自动排样、预留地避让、优先级 / 纸边偏好、改文变动追踪、手工钉注与缩纸冲突
预览，并内置题目要求 5 的确定性样例与自检。

**纯静态、零依赖、无构建**：`index.html` + `styles.css` + `js/engine.js`（纯排版引擎，
UMD，浏览器 / Node 共用）+ `js/app.js`（交互层）。

## 运行

直接用浏览器打开 `index.html` 即可；或起一个静态服务器：

```bash
python3 -m http.server 8000
# 打开 http://localhost:8000
```

## 验证

```bash
npm test
# 等价于 node --test test/engine.test.js

# 可选：用本机 Chrome 跑 CDP 交互冒烟（拖选加批、要求5点击序列、钉冲突/释放、角标跳转）
npm run browser-check   # 需安装 Google Chrome；截图输出到 /tmp/marg-cdp-*.png
```

测试覆盖：

- 要求 5 的完整序列：左右边各 3 行、两条各 2 行的批语（均首选右、允许左）
  → 右排第一条、左排后一条；左边预留 2 行后，页末**恰好只多后一条**；
- 含页码预留块时结论不变；
- 排序规则（正文出现先后 → 同锚点优先级 → 人工顺序）；
- 跨列锚点两端坐标映射到同一条旁注；
- 所有页面的排法都不与预留印记 / 页码区间相交；
- 改长批语后 `diffLayout` 标出换边 / 挪到页末的级联变化；
- 钉注缩纸冲突、钉意图保留、释放预览给出不同位置且不改原状态。

页面右侧「题设自检」页会运行同一套 `MarginalEngine.runAllChecks()` 并展示逐步断言；
也可点「在样例页复现要求 5」观看分步演示。控制台会打印
`[边批小样铺] 自检 x/8 通过`。

## 功能对照

| 需求 | 实现 |
| --- | --- |
| 1. 内置短文生成右→左正文列；选字 / 选段；跨列两端跳到同一旁注 | 三页内置短文（《陋室铭》《爱莲说》《记承天寺夜游》）+ 题设样例页；自定义格网逐字渲染；拖选 / 点选；锚点两端同号角标与 SVG 连线，角标、纸边卡、列表双向定位 |
| 2. 优先级、可占纸边、就近排、不足换边；预留印记与页码禁占 | 引擎按 `a0 → priority ↓ → manualOrder` 入队；每条注按 `edges` 偏好顺序在轨道槽内找离锚点最近的连续空槽；`reservations`（seal / pagenum，支持贴顶 / 贴底 / 任意槽）参与区间互斥 |
| 3. 纸边按正文先后排列；同锚点按优先级与人工顺序；改写法标出换边 / 页末 | 队列排序 + 就近槽位；改文防抖重排，`diffLayout` 输出 edge-switch / to-end / from-end / shift；纸面挂 `flash-change` 与差异标签，「排版变动」页列出全部受影响注 |
| 4. 手工钉住；缩纸冲突；保留钉意图；试一次释放效果 | 卡片图钉把当前 `{edge,start}` 写入 `note.pin`；「纸张行格」滑块（6–20 行）缩小纸高；钉位越界 / 相撞时红色冲突卡 + 原因；引擎以 `previewReleaseId` 试排一次，纸面渲染虚线幽灵卡与「释放后 → …」，可采用释放或保留 |
| 5. 3 行边样例与左边预留 2 行验收 | 「题设验收样例」页（`createScenarioPage`，`rows:3`，两条 `lines:2`，`edges:['right','left']`）；页内按钮一键预留 / 撤销 / 重置；自检与 Node 测试断言页末仅 `sc-b` |

## 给自动化检查的接口

```js
window.MarginalEngine.runReq5()          // 要求 5 的逐步断言 { ok, steps }
window.MarginalEngine.runAllChecks()     // 全部规则自检
window.Marginalia.scenarioSnapshot()     // 标准样例预留前后两版布局
window.Marginalia.layout()               // 当前页面的实时布局
```

关键 DOM 锚点：

- 页面签：`#pageTabs .page-tab[data-id="scenario"]`
- 左边预留按钮：`[data-action="sc-reserve"]`
- 页末顺延区：`#pageEndList`（预留后出现 `[data-tray-id="sc-b"]`）
- 自检报告：`#checkReport .check-card[data-check="req5"]`（`.pass` / `.fail`）
- 缩纸滑块：`#sizeSlider`；冲突卡：`.note-item.has-conflict` / `.note-card.conflict`

## 目录

```
index.html          页面骨架与工作台
styles.css          手抄本纸面、槽位、卡片、冲突 / 幽灵 / 动效
js/engine.js        纯排版引擎 + 内置短文 + 样例工厂 + 自检（UMD）
js/app.js           渲染、拖选、事件、钉注 / 冲突 / 复现编排
test/engine.test.js Node 断言（node:test）
```
