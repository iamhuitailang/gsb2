# 皮影戏排位预览（shadow-puppet-blocking）

一个简化的皮影戏排位模拟器：同屏对照**后台俯视站位**与**幕上成像**，
用来排剪影从布帘哪头进出、谁挡住谁、移动光源后哪里被幕布裁掉。

纯 TypeScript 实现，核心计算（投影、采样、覆盖栈、裁切、遮挡面积）不依赖 DOM，
界面用原生 Canvas 2D 渲染，无第三方运行时依赖。

## 启动

```bash
npm install
npm run dev        # 开发服务器（默认 http://localhost:5173）
npm run build      # 类型检查 + 生产构建到 dist/
npm run test       # 18 个纯逻辑单元测试（vitest）
```

## 简化规则（与真实皮影的对应关系）

- 世界坐标 `(x, y, z)`：光源在 `z=0`，幕布平面在 `z=D`（默认 300）。
  剪影片是平行于幕布的平面薄片，每个形只有一个深度 `z`，俯视时画成一条横段。
- **中心投影**：光源 L、片上点 P、幕面三点共线，缩放系数
  `k = (D − Lz) / (pz − Lz)`，幕上坐标 `= L + (P − L)·k`。
  片越靠近光源（z 越小）k 越大、影子越大；贴在幕上（z=D）时 k=1，等大。
  顶栏与侧栏始终标出当前 k 值，即「大小比」。
- **覆盖顺序只看 z**：z 小的靠近光源、挡在前面，与 x/y 无关。
- 幕布是 `width × height` 的矩形；投影超出矩形的部分按
  Sutherland–Hodgman 算法裁掉，幕外部分在幕上视图用红虚线 + 菱形标记保留。
- 片形自带：人形、矩形、菱形、圆、树（`src/shapes.ts`），均为简单多边形。
- 遮挡面积因为人形是**凹多边形**，解析裁剪不适用，改用栅格采样估算
  （约 200×200 格），用于排练时的相对比较，不是精确面积。

## 五条需求落在哪

1. **双视图 + 可移动图形 + 大小比**
   `src/render/topView.ts`（俯视图，含光源、幕线、投影视线）与
   `src/render/screenView.ts`（幕上成像）；投影在 `src/projection.ts`。
   图形在时间格上的移动全部表达为关键帧（`src/store.ts`）。
2. **像素点查覆盖顺序 / 单独隐藏不丢形**
   `src/query.ts` 的 `stackAt` 对**未裁切**投影做点在多边形内判断，
   被前片压住、甚至已被幕布裁掉的部分都仍在栈内；隐藏的形标注 `hidden` 但不消失。
   片列表里的「隐藏」按钮与「只看选中 / 全部显示」配合核对。
3. **移动光源不改站位 / 跨出边缘可定位**
   `Store.moveLight` 只改 `scene.light`，关键帧站位字节不变（有测试守护）。
   幕上每个幕外顶点画红色菱形，点击或在报告面板点击都能选中所属剪影片。
4. **等速 / 保持到下一拍 / 跳查=顺播 / 前后对调**
   `samplePiece` 是唯一的时间采样入口：`linear` 线性插值、`step` 段内保持；
   播放与拖动时间格走同一个纯函数，因此同一时间点帧必然相同。
   「前后对调」按钮交换两形当前拍的 z，遮挡报告立即反映谁被盖。
   半拍拖动会先吸附到最近的整数拍再写关键帧。
5. **两个小样 + 帧图导出**
   - 小样①「正好重合」：后片片形放大 1.5 倍，使 `1.5 × k后 = k前`，投影逐点重合；
   - 小样②「只遮半身」：两人深度不同、横向错开约半个身位。
   「导出当前帧」同时下载 PNG（幕上画面 + 时间/大小比/裁切标注）与
   JSON（`src/export.ts`，含 time、imageScale、crop.outsidePoints、croppedArea）。

## 操作速查

| 操作 | 效果 |
| --- | --- |
| 拖动俯视图中的形 | 在当前（吸附后的）拍改后台 x/z 站位 |
| 拖动俯视图中的 ● 光源 | 只改光源，站位不动 |
| 拖动幕上视图中的剪影 | 按当前 k 反投影成后台位移，写 x/y |
| 点击幕上任意像素 | 侧栏列出该像素从前到后的覆盖栈 |
| 拖动时间格菱形 / 点击轨道 | 移动关键帧拍点 / 跳转播放头 |
| 空格 | 播放 / 暂停（1 拍 = 0.8 秒） |
| 侧栏数字输入 | 精确改 x/y/z/片形缩放、切换 linear/step |

## 目录结构

```
src/
  types.ts        领域模型
  geometry.ts     多边形、矩形裁切、栅格采样相交面积
  projection.ts   关键帧采样、中心投影、buildFrame
  query.ts        像素覆盖栈、遮挡报告、跨边片列表
  export.ts       帧 JSON 结构与下载
  shapes.ts       自带多边形片形
  presets.ts      四个小样场景
  store.ts        状态与编辑操作（关键帧、吸附、对调、光源）
  render/         三个 Canvas 渲染器与坐标变换
  ui/panels.ts    侧栏面板
  app.ts          交互编排与导出
test/
  core.test.ts    18 个单元测试，按五条需求分组
  harness/        headless Chrome 验证脚本（配合仓库根目录的 *.html）
```

## 浏览器验证页（开发用）

仓库根目录的 `smoke.html / preset.html / shot4.html / export.html / png.html`
是 headless Chrome 验证入口，复用 `test/shell.ts` 注入与正式页相同的 DOM：

```bash
npm run dev
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --headless --disable-gpu --dump-dom \
  --virtual-time-budget=5000 http://localhost:5173/smoke.html
```
