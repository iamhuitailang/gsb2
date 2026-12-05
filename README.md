# 简谱移调对照台（jianpu-transpose）

一个纯本地运行的 TypeScript 小工具，用来在练习移调时对照「简谱记号」与「实际听到的音高」，
重点处理过门临时换调中心、跨换调边界的延音，以及声部音域出界问题。所有数据都留在浏览器里，
不访问任何网络。

## 启动

```bash
npm install
npm run dev        # 打开终端给出的本地地址（默认 http://localhost:5173）
```

其他命令：

```bash
npm test           # 乐理/引擎/导出单元测试（vitest）
npm run build      # 类型检查 + 生产构建到 dist/
npm run smoke      # 零依赖端到端冒烟：驱动本机 headless Chrome 点一遍界面
npm run print-export   # 在终端打印一份“原谱+移调谱”排练稿示例
```

`npm run smoke` 通过 Chrome DevTools Protocol 工作，Node ≥ 22 自带的全局 `fetch`/`WebSocket`
即可，不需要安装 Playwright/Puppeteer。默认找 macOS 的 Google Chrome，可用 `CHROME_BIN`
环境变量指定别的浏览器。

## 核心约定

- 简谱由 **音级（1..7）+ 八度偏移 + 临时升降（半音）** 三元组表示，实际音高按所在区的
  调中心解释，换算见 `src/lib/theory.ts`。
- 简谱 `1`（不带八度点）锚定在中央 C 所在八度带：C 调 1=C4(MIDI 60)、G 调 1=G4(67)、
  F 调 1=F4(65)。高八度点 +12 半音，低八度点 -12。
- 谱面由若干**区**组成，每区一个调中心；区边界就是换调标记（如「过门后 1=G」）。
- 所有移调都是纯函数，输出新谱与逐项变化记录，未选中的区在结构上不被修改。

## 需求与代码/界面的对应

| 需求 | 实现位置 | 界面操作 |
| --- | --- | --- |
| 1. 内置两段谱，分区设调中心+换调标记，标出实际音高 | `src/lib/scores.ts`、`src/lib/model.ts` | 面板 ① 选谱；面板 ② 顶行区带显示 `1=X` 与标记，每格显示简谱与实际音名 |
| 2a. 保留听到的音高（只重拼写） | `transposeZone(..., 'keep-pitch')` | 面板 ① 选「保留听到的音高」→ 执行移调 |
| 2b. 音级随调走（整体平移） | `transposeZone(..., 'keep-degree')` | 面板 ① 选「音级随调走」 |
| 2c. 修改前后参考音、未选区不动 | `src/lib/engine.ts` 的 `NoteChange` | 面板 ③ 逐音列出改前/改后简谱与音名、半音差 |
| 3. 跨界延音断开或保持连贯，短合成音核对 | `TiePolicy`、`src/lib/audio.ts` | 面板 ① 选策略；面板 ②「核对」按钮用 Web Audio 弹两端与连贯长音 |
| 3b. 滑动换调边界提示受影响连接 | `slideBoundary()` | 面板 ⑤ 拖滑块，松开后列出受影响连接与同音状态 |
| 4. 声部音域限制，出界音与半音差 | `checkRanges()`、`RangeViolation` | 面板 ④ 可编辑上下限（MIDI），出界格红色高亮并标半音差 |
| 4b. 单独移动八度，只重算相关位置 | `shiftOctave()` | 面板 ② 每格 `↑8`/`↓8`，只重算端点相邻的延音 |
| 5. 两处同名异音例子 + 跨界延音 | 谱一/谱二内置，`renderExamples` | 面板 ⑥ 自动从原谱提取同字形异音对，可对比试听 |
| 5b. 导出原谱与移调谱 | `src/lib/export.ts` | 面板 ⑦ 导出 `.txt` 排练稿或 `.json` 结构化数据 |

## 两段内置谱

- **谱一《过门换调》（1=C → 1=G）**：位置 1 与 5 都是不带点的简谱 `1`，
  实际分别唱 C4 与 G4；位置 2 与 7 都是 `7`，实际分别唱 B4 与 F#5
  （位置 3 与 8 的 `3` 也分别唱 E4 与 B4）。
  位置 4→5 是一条同音高（G4）跨界延音，拼写却从 `5` 变成 `1`。
- **谱二《近关系滑动》（1=C → 1=F → 1=C）**：两条同音高跨界延音，
  伴唱位置 7 的 F4 超出其上界 D4 共 3 个半音，用于演示出界提示。

## 目录结构

```
src/
  lib/
    theory.ts    # 调中心、音级、临时升降与 MIDI 的双向换算
    model.ts     # 谱面/区/声部数据模型与延音连接扫描
    scores.ts    # 两段内置谱
    engine.ts    # 移调、延音策略、八度移动、边界滑动、音域检查（纯函数）
    audio.ts     # Web Audio 短合成音
    export.ts    # JSON 与纯文本排练稿导出
  app.ts         # 界面渲染与事件
  main.ts
test/            # vitest 单元测试
scripts/
  e2e-smoke.mjs  # CDP 端到端冒烟
  print-export.mjs
```
