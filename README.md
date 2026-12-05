# 屋面瓦两排波形 · 贴合 / 穿入 / 间隙分析

只讨论二维**截面折线与接线**，不做三维施工。在网页上画两排波形瓦与一个可调整错位的重叠段，
在共享水平尺上标出哪些位置**连续贴合**、哪些位置**相碰穿入**、哪些位置**留有间隙**。

## 运行

```bash
npm install
npm run build        # 打包到 dist/bundle.js
npm run serve        # 静态托管，浏览器打开 http://127.0.0.1:8231/index.html
```

其它命令：

```bash
npm run typecheck    # tsc 严格类型检查
npm test             # Node 侧几何自检（9 组，含边界小样）
npm run smoke        # 需先 npm run serve；Playwright 无头浏览器冒烟（18 项）
```

## 功能与需求对照

| 需求 | 实现位置 |
| --- | --- |
| 两排波形 + 可调错位重叠段；改波距 / 起点 / 每波折线 | `src/geometry.ts` 周期折线求值；`src/ui.ts` 控制面板可增删折点 |
| 共享水平尺标贴合 / 穿入 / 间隙；切厚度或容差立即找回区间 | `analyzeSegments()` 按线性单元精确求 `g=0`、`g=容差` 交点，参数变化即重算 |
| 中段裁切保持波形相位；翻面只镜像 y、x 仍按原长尺 | 相位由 `startX` 与 `modulo(x-startX, pitch)` 决定，裁切只改窗口；`flipped` 仅取负 y |
| 固定搭接点后搜索错位，列并列方案与最深冲突 | `searchShifts()` 约束锚点贴合，按穿入总长/间隙总长评分，返回 ≤8 个方案 |
| 间距 4/6 小样、峰落谷、正好贴合不穿过的边界测试、可导出区间表 | `buildBoundaryCase()`；`selfCheckBoundary()`；CSV / JSON 导出按钮 |

## 几何约定

- 每排瓦由**中线折线**描述：单波内给出 `(x, y)` 折点（`0..pitch`，自动周期闭合），
  沿长尺按波距 `pitch` 周期延拓，相位由 `startX` 锚定。
- 厚度带沿中线垂直方向对称展开半厚 `thickness/2`。
- 间隙 `gap(x) = A 底面 − B 顶面`（A 在 B 上方）：
  - `gap > tolerance`：留有间隙；
  - `0 ≤ gap ≤ tolerance`：连续贴合（容差内算贴合）；
  - `gap < 0`：相碰穿入，绝对值即穿深。
- 间隙场是**分段线性函数**，断点来自两排折线的全部相位断点；区间边界用线性插值精确求出，
  不依赖网格近似，因此切换厚度 / 容差后区间结构稳定可复现。
- `shift` 沿长尺平移 B（保持其自身相位），`lift` 垂直抬升 B；二者都不改变折线形状。

## 文件结构

```
src/
  types.ts      共享类型
  geometry.ts   周期折线、厚度带、间隙场、区间划分、错位搜索
  presets.ts    波距 4/6 边界小样、CSV/JSON 导出、几何自检
  ui.ts         SVG 渲染、控制面板、交互
  main.ts       入口
tests/
  test-geometry.ts  Node 侧几何测试
  smoke.mts         无头浏览器冒烟（需运行中的静态服务器）
index.html / styles.css
```

## 边界小样说明

`buildBoundaryCase()`：A 波距 4、B 波距 6 且 B 翻面；选择 `shift` 使 B 的一个波峰
（翻面后成为最低点）在锚点 `x=12` 处正对 A 的波谷，再自动求 `lift` 把全段最小间隙压到恰好 0。
该小样在公共范围内**零穿入且至少一段贴合**，作为“正好贴合且不穿过”的边界回归测试，
页面顶部与 `npm test` 都会显示自检结果。
