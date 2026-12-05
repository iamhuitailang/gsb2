# 旧教材分步图示核对演示包（lecture-steps-demo）

一套零运行时依赖的 TypeScript 引擎，用来核对旧教材中“圆点 / 三角 / 短划”
分步图示的开关步骤是否与原讲义一致。核心是一个纯函数状态机：
**同一条操作路径永远折叠出同一个画面**，回放、复现、分歧对照都建立在这个保证上。

## 五条要求的落点

| 要求 | 实现位置 | 验证测试 |
| --- | --- | --- |
| 1. 基础图层与分步项同页保存，每项可查来源与所在页，支持跨页参考 | `src/core/types.ts`、`graph.ts`（`itemUsages` 索引）、`usage.ts`（`traceItem`） | `tests/requirement1-sources.test.ts` |
| 2. 分支切换时 inherited 继承、branch 专属，会合后无残留图层 | `navigation.ts` 的 `foldPath`（路径折叠）、`Navigator`、`findBranchLeaks` | `tests/requirement2-branches.test.ts` |
| 3. 中间步骤片段只带实际需要的项；来源改动列影响、逐项选择更新 | `usage.ts` 的 `extractFragment` / `listSourceChangeImpact` / `applySourceUpdateDecisions` | `tests/requirement3-fragments.test.ts` |
| 4. 同步骤异样貌时给出两段最短操作过程，可逐步回放 | `divergence.ts` 的 `findShortestDivergentRoutes`（BFS + 画面签名） | `tests/requirement4-divergence.test.ts` |
| 5. 内置“先三角、两路会合分别保留/隐藏”样例；导出包带路径与前置图层，重开可复现 | `sample.ts`、`package.ts`（导出/校验和/重放） | `tests/requirement5-package.test.ts` |

结构护栏（坏数据在校验阶段即被拒绝）见 `tests/validation-guardrails.test.ts`。

## 核心模型

- `LayerItem`：一个可单独开关的图示元素，带 `source`（书名/页码/图号/备注）、
  `homePageId`（归属页）。被别页引用时归属不变，引用登记在页面的
  `referencedItemIds` 里。
- `Step` / `StepEdge`：步骤图。根步骤是页面初始画面；每条边代表学生一次点选，
  边上挂若干 `Effect`。
- `Effect.scope`：
  - `inherited`：沿路径累积的普通开关，符号“继承之前的状态”进入后续共同步骤。
  - `branch`：只属于当前分支。路径折叠时记录其所属 `branchId`，一旦路径走到
    共同步骤或别的分支，引擎自动回收，不允许在会合连线上显式声明（校验拒绝）。

## 内置样例（需求 5）

`src/core/sample.ts` 的第 42 页图 3-7：

1. 根画面只有基础圆点；
2. 点“显示三角”，三角以 inherited 出现（共同步骤）；
3. 分叉：路线 A 出现分支圆点、路线 B 出现分支短划（均为 branch）；
4. 两路在 `s4-merge` 会合——A 路保留三角，B 路显式隐藏三角；
   分支圆点/短划在会合时由引擎自动回收。
   因此同一步骤 `s4-merge` 有两种样貌，差异项正是三角，
   `findShortestDivergentRoutes` 自动给出两条各 3 步的最短对照路线。

## 使用方法

```bash
npm install
npm test                 # 32 个测试，逐条对应五条要求
npm run typecheck        # 严格类型检查（strict + noUncheckedIndexedAccess）
npm run generate:samples # 生成演示包 JSON 与浏览器 bundle
npm run check:reproduce  # 重开演示包，逐条复现路径画面并核对校验和
```

浏览器演示（纯静态，无网络请求）：

```bash
npm run build:web
npx serve public         # 或任意静态服务器打开 public/index.html
```

页面上可逐次点选、回退、返回根画面，右侧实时显示当前图层的作用域标注、
逐项溯源，以及同步骤异样貌的两段最短操作过程；底部可一键导出演示包 JSON
并立即“重开复现校验”。

## 演示包格式

`samples/triangle-merge.demo.json`（由 `npm run generate:samples` 生成，
已在 `.gitignore` 中忽略，可随时重新生成）：

- `deck`：完整讲义（页面、步骤图、图层项与出处）；
- `replays`：每条根→叶子路径与最短对照路径，含 `edgeIds`（操作路径）、
  `prerequisiteItemIds`（前置/基础图层）、`expectedVisibleItemIds`（画面签名）；
- `checksum`：规范化 JSON 的 FNV-1a 哈希。

重开时先核对校验和（防数据被改），再**重新执行引擎**逐条重放路径并比对画面，
即使有人重算校验和篡改了预期签名，画面复现环节仍会失败。
