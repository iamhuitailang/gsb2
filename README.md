# 纸偶提线走位图（puppet-wiring-board）

给一台纸偶戏做台前台后两套走位图的纯前端 TypeScript 工具：后台看提线人手上是哪根绳，
前台（观众那头）看是哪只手动，两张图来回翻编号不会弄反。

## 核心不变量

- **绳号属于绳本身**：`string.number` 创建时分配，永不随杆位、挂点、视角变化而重排。
  所有图形元素带稳定 `data-id`，事件只回传 id，绳号一律由 id 反查——拖杆、缩放、镜像
  都不会把编号误分给相邻的线。
- **前台 = 后台的纵轴镜像**（x 取反，y 不变）。所有几何只存一份后台坐标，前台实时镜像生成；
  因此「后台从左数第二根接在观众右侧」由变换本身保证，视角切换、缩放、平移都不改变关系。

## 五条需求的落点

1. **内置纸偶双视图、挂点联动选中** — `src/core/data.ts` 内置 6 挂点（头顶/左右手/后背/左右膝）、
   6 杆位、6 根绳；`src/ui/render.ts` 同一套绘制函数渲染两张图，点任一元素两张图按同一 id 高亮。
2. **交叉 vs 转向环** — 交叉是几何计算结果（`findCrossings`），渲染成跳线弧、无节点；
   转向环是绳身上的实体节点（`StringDef.route` 引用 ring id），画空心圆环且环两侧同色同号。
   图例小样在页面侧栏固定展示。换线后旧挂点自动生成可读残影（`reassignString` → `ghosts`）。
3. **固定时刻线长** — 每个动作含若干 keyframe（绝对线长 cm，按 stringId 存储），
   时间轴拖动时 `lengthsAt` 线性插值并在选中绳上显示当前应调长度；编辑线长不触碰编号。
4. **停用 / 恢复一根线** — `setStringActive` 只翻转 `active`，动作的 keyframe 引用原样保留，
   恢复无需重新连线；导出前 `runExportChecks` 报错列出仍引用它的动作。
5. **对照样例 + 走位稿** — `REFERENCE_SAMPLE` 固定演示「后台左数第二根 → 观众右手侧」，
   双视角卡片同数据镜像；导出 Markdown 带编号走位稿（编号总表、交叉/环说明、各动作时刻表、
   对照口令）+ 机器可读 JSON。

## 目录结构

```
src/core/    领域模型与纯逻辑（无 DOM，可单测）
  types.ts     数据结构与编号/坐标约定
  geometry.ts  镜像变换、折线、交叉检测、命中测试
  actions.ts   换线留痕、停用、关键帧、导出检查
  data.ts      内置纸偶与对照样例
  export.ts    走位稿 Markdown / JSON 生成
src/ui/      SVG 渲染与页面交互
src/tests/   node:test 规则测试（8 组）
src/tools/   命令行导出
tools/       开发服务器、浏览器冒烟脚本
```

## 使用

```bash
npm install
npm test                 # 类型检查 + 8 组核心规则测试
npm run build            # 编译 node 工具与浏览器产物（dist/）
npm run dev              # 开发服务器 http://localhost:5173
npm run export           # 命令行直接生成走位稿到 exports/
node tools/browser-smoke.mjs   # 浏览器交互冒烟（需先起 dev 服务器、build:web）
```

页面操作：滚轮以光标为锚缩放、拖空白平移、拖杆位横移预览；点绳/杆位/挂点双视图联动；
⌘/Ctrl+Z 撤销；图纸自动存 localStorage，可一键恢复内置数据。
