# A/B 提示音试听台

两套**程序合成**的小提示音（A 版「清亮金属铃」/ B 版「柔和暖音」）的盲听匹配测试工具，
面向「同一个浏览器里让多位同事各答几轮、做完再揭晓在比哪版」的场景。
纯静态、零依赖、零构建：声音由 Web Audio 按种子实时合成，答卷与全部试听流水存在浏览器
`localStorage`，刷新/关机后可回到原轮次继续，测试顺序与结果都能导出查回去。

## 运行

直接用浏览器打开 `index.html` 也可以（经典脚本，无 ES Module 跨域问题）；
推荐起一个本地静态服务（质检/录屏都按这个方式）：

```bash
npm run serve          # 等价 python3 -m http.server 8000
# 然后打开 http://localhost:8000
```

## 自检

```bash
npm test               # node test/smoke.cjs：22 组纯逻辑测试（种子计划/平衡/状态机/持久化）
npm run e2e            # python3 tests/e2e_refresh_verify.py：Playwright 浏览器端到端核验
                       # （需 pip install playwright；本机已装并缓存 Chromium 时可直接跑）
```

E2E 会自动起静态服务、开无头浏览器，覆盖：固定 8 轮演示「答 3 轮→刷新→答完」与
「同种子一口气跑完」的逐轮计划/答案/试听顺序比对、锁定前后真相可见性、锁定后重定向与
另开新测试、换听者独立、中途放弃标记隔离、复核三类筛选、OfflineAudioContext 验证 A/B
声音都有声且 A 更亮；截图落在 `tests/screenshots/`。

清空本机全部测试数据：页面右上角「清空数据」（有二次确认）；或浏览器控制台执行
`localStorage.removeItem('ab-cue-listening-test-v1')` 后刷新。

## 用法与需求对照

1. **成对 A/B 参考音 + 未知 X，记录判断与试听顺序**
   每轮三张播放卡：`参考音 A`、`参考音 B`、`未知音 X`。A/B 是同一动机（种子生成的
   音高/节奏）套用两套不同合成音色；X 按该轮冻结的 `xSide` 用同一纯函数生成，与来源
   参考音严格同源。必须把 A、B、X 各播放至少一次后判断按钮才解锁（可无限重听）。
   每次播放都写入 `playEvents`（序号、片段、时间），并汇总重听次数与「首次试听顺序」；
   判断选择、变更历史、作答时间一并落盘。**锁定前任何界面都不渲染 X 的真实来源**。

2. **等量 X + 暂停/重听 + 刷新续测 + 身份不重抽**
   轮数只提供偶数（8/10/12/16），计划由「等量 A/B 牌堆 + mulberry32 种子洗牌」生成，
   严格 A、B 各半。轮次计划在**创建答卷时生成一次并冻结**在 `sheet.plan`（含每轮
   `xSide` 与 `motifSeed`），之后刷新、续答、改答案都不会重新抽取；读盘归一化时若计划
   缺失也只会用同一种子确定性重建出同一份计划。顶部「暂停」给出暂停面板；播放按钮随时
   重听。作答与当前轮次（`currentIndex`）每次动作即存，刷新后回到原来的轮次。

3. **换听者独立 + 中途放弃标记**
   首页可创建多张答卷，每张有独立听者称呼、种子、计划与答复；「模拟换到下一位听者」
   会填入新的称呼建议。暂停面板或复核页可「标记为中途放弃」：写入 `abandonedAt`、
   `abandonRound`（停在第几轮）、备注，并在该轮打 `abandonedHere` 点。放弃答卷进入
   写保护——答题路由直接重定向到复核，任何答复/跳过/撤回动作都被核心层拒绝；
   已答轮次原样保留并在复核中计数，但答卷状态为 `abandoned`、首页单独分组，
   不会混进完成答卷，也不能被另一人接着填。另一位听者必须新建自己的答卷。

4. **复核视图：三类清单 + 锁定后揭晓 + 锁定后只能新开**
   `#/review/<sheetId>` 列出每张答卷的统计卡（完成=已记录判断 / 未答=pending /
   主动跳过=skipped）与带计数的筛选标签；每轮可展开播放流水和判断变更历史。
   锁定是整张答卷级别的复核动作（有确认弹窗，含未答轮数警告）：**锁定前真相列只显示
   「锁定后显示真实来源」**；锁定后每轮显示 `真实 X = A/B`（`data-truth`）、与判断的
   对错、跳过/未答结果、成绩汇总，以及 A/B 两版声音的设计说明；固定演示卷还会显示与
   标准固定计划的四项一致性核验。锁定卷只读：访问答题路由被重定向回复核，页面不再有
   选择/跳过控件；唯一后续动作是「导出该答卷 JSON」和「单独开一张新测试」（新 id、
   独立记录；固定演示新卷沿用固定种子，自定义卷重新随机种子）。放弃卷也可被锁定归档，
   放弃标记与锁定标记同时保留。

5. **固定 8 轮演示（4A/4B）与可验证的中断一致性**
   首页「开始固定 8 轮演示」使用写死种子 `20261203`，标准 X 顺序快照为
   `B A B B A A B A`（4A/4B，由 `test/smoke.cjs` 快照锚定）。需求第 5 条的验收路径
   已自动化在 `tests/e2e_refresh_verify.py` 场景 1：同一固定种子下，中断卷答完前 3 轮
   刷新后续跑，与全新上下文里一口气跑完的对照卷，`plan` 整份（X 身份 + 每轮动机种子）
   深度相等、前 3 轮答案刷新后保留、第 4 轮起顺序一致、每轮试听片段序列一致。
   人工核验也可分别导出两张答卷 JSON 比对 `plan` 字段。

## 目录结构

```
index.html                     页面骨架（页头/主容器/Toast）
styles.css                     全部样式与响应式
js/data.js                     常量：存储键、固定种子、轮数选项、A/B 音色参数与文案
js/core.js                     纯逻辑层（无 DOM）：PRNG、平衡计划、cueSpec、状态机、
                               持久化归一化、统计/导出；浏览器挂 window.AB_CORE，
                               Node 下 module.exports 供测试复用
js/audio.js                    Web Audio 合成播放 + OfflineAudioContext 声学特征分析
js/app.js                      路由、渲染、事件委托、弹窗、下载、window.AB_APP 调试钩子
test/smoke.cjs                 22 组零依赖 Node 逻辑测试（npm test）
tests/e2e_refresh_verify.py    Playwright 端到端核验 + 截图（npm run e2e）
```

## 数据模型（localStorage 键 `ab-cue-listening-test-v1`）

```jsonc
{
  "version": 1,
  "activeSheetId": "sheet_xxx",
  "sheets": {
    "<sheetId>": {
      "id": "sheet_xxx",
      "listener": "同事小王",
      "kind": "fixed-demo | custom",
      "seed": 20261203,            // 答卷种子；固定演示写死，自定义可指定/随机
      "roundsCount": 8,
      "plan": [ { "index": 0, "motifSeed": 1295465952, "xSide": "B" } ], // 创建即冻结
      "rounds": [ {
        "index": 0,
        "status": "pending|answered|skipped",
        "choice": "A|B|null",
        "history": [ {"choice":"A","at":"ISO"} ],
        "playEvents": [ {"seq":1,"clip":"A|B|X","at":"ISO"} ],
        "replayCounts": {"A":2,"B":1,"X":1},
        "firstPlayOrder": ["A","B","X"],
        "answeredAt": "ISO", "skippedAt": "ISO",
        "abandonedHere": false, "abandonedAt": null
      } ],
      "events": [ {"at":"ISO","type":"created|session_open|round_enter|answer|skip|pause|resume|abandon|lock", ...} ],
      "status": "active|finished|abandoned",
      "abandonedAt": "ISO|null", "abandonRound": 3, "abandonNote": "",
      "lockedAt": "ISO|null", "lockNote": ""
    }
  }
}
```

界面状态派生规则：`lockedAt` 存在 → 已锁定（只读揭晓）；否则 `abandonedAt` 存在 →
已放弃（写保护+标记）；否则全部轮次 resolved → `finished`（待锁定）；否则 `active`。

## 复现指导（质检/录屏）

- 初始化/清理：页面「清空数据」，或仓库根目录 `git checkout -- .` 不影响浏览器数据；
  浏览器数据与仓库无关，清 localStorage 即可。
- 启动：`cd tasks/46856/repo && python3 -m http.server 8000`，访问 http://localhost:8000 。
- 建议录屏动线：首页点「开始固定 8 轮演示」→ 第 1 轮依次播放 A/B/X、选判断、下一轮
  → 答到第 3 轮后刷新（验证回到第 4 轮且前 3 轮答案在）→ 答完 → 复核视图看三类计数
  → 锁定 → 看每轮真相/对错/A-B 声音说明/顺序核验 → 首页新建第二位听者演示独立，
  或暂停→放弃演示标记隔离。
- 自动化证据：`npm test` 与 `npm run e2e` 均应全绿；E2E 截图在 `tests/screenshots/`。
