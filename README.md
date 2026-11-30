# 展签版式编辑器

浏览器内的展签（博物馆说明牌）版式编辑页：用两套模板批量排版，再对个别展签做单独调整。
零依赖、零构建，原生 ES Module + SVG，直接用静态服务器打开即可。

## 运行

```bash
npm run serve        # 等价 python3 -m http.server 8129
# 浏览器打开 http://localhost:8129/index.html
```

## 自动化验证

```bash
npm test             # node:test 纯逻辑测试（18 项）
```

浏览器端交互验证（需要本机装有 Google Chrome，脚本通过 CDP 驱动真实指针事件）：

```bash
python3 -m http.server 8129 &
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --headless --remote-debugging-port=9222 --user-data-dir=/tmp/cdp-profile about:blank &
node tests/browser/cdp-smoke.mjs     # 21 项功能断言
node tests/browser/cdp-pointer.mjs   # 8 项真实拖动/取消/撤销断言
```

页面工具栏的「往返自检」按钮会在浏览器内完成一次 导出 → 重新导入 → 逐项比对，
把每张展签的矩形、对齐关系、文字内容、锁定状态结果展示在右侧面板。

## 目录结构

```
index.html              页面骨架（工具栏 / SVG 画布 / 检查器）
styles.css
src/
  geometry.js           纯几何：矩形、越界、世界坐标吸附（mm 单位，与 zoom 无关）
  templates.js          两款模板（100×80 / 70×50）、共用参考线定义与文字样式
  state.js              文档模型：参考线/例外解析、批量拖动计划、模板预览与提交、逐项恢复
  history.js            深快照撤销/重做（例外配置随位置一起回退）
  serialize.js          导出/导入/往返校验（含导出时刻位置快照）
  sample.js             内置样例：普通项 / 手调项 / 锁定项
  view.js               缩放平移与屏幕↔世界坐标换算
  renderer.js           SVG 渲染：参考线、跟随/锁定/越界标记、模板幽灵预览
  app.js                指针状态机、吸附、检查器、模板编辑、导入导出
tests/                  node:test 单元测试
tests/browser/          CDP 浏览器真实交互测试
```

## 需求对照

1. **两款模板 + 共用参考线/样式 + 各自内容可编辑**
   - `templates.js`：大展签 100×80、小展签 70×50，共享同一组参考线 id（左对齐线、
     右界、编号/标题/说明基线）和文字样式字段；模板默认文字与参考线局部位置各自独立。
   - 模板编辑面板可改参考线数值、共用文字样式（字号/字重/颜色）、默认文字。

2. **多选批量调参考线，拖动中显示跟随对象，锁定与越界有提示**
   - `planGuideDrag` 把选中展签分为 跟随 / 锁定 / 已有例外 三类；
     拖动时画布用蓝/红/橙三色参考线区分，底部提示条实时显示各类数量与位移(mm)。
   - 锁定展签带「锁」角标且拒绝一切移动；元素超出展签、展签超出画板分别有红色标记
     与检查器越界数值（各方向超出多少 mm）。

3. **模板改动预览覆盖范围，手调内容作为例外保留，可逐项恢复**
   - `previewTemplateGuideChange` 给出每个受影响展签的 `from → to` 世界坐标；
     应用前可逐展签勾选「保留旧位置」，旧位置固化为 `templateOverrides`。
   - 已有的 `guideOverrides`（参考线手调）、`elementExceptions`（元素位移）、
     `textOverrides`（文字编辑）天然不被模板覆盖；检查器的「例外项」清单支持逐项恢复，
     也可一键全部恢复模板。

4. **缩放/平移下吸附与实际位置一致；取消拖动与撤销批量改动时例外一起恢复**
   - 所有吸附与位移判定都在世界坐标(mm)下进行，屏幕像素只在指针入口处按 `1/zoom`
     换算；吸附阈值固定 2.5mm，不随倍率变化（`geometry.snapPosition` 有测试）。
   - Esc 取消拖动：用拖动前快照整体恢复且不入历史栈；
     撤销基于完整深快照，`guideOverrides` 等例外配置随位置一起回退（有测试）。

5. **含锁定/手调/普通项的样例 + 导出/导入位置与对齐校验**
   - `sample.js` 内置 6 张展签（3 大 3 小，含 1 张锁定、2 张带手调例外）。
   - 导出 JSON 内嵌每个元素的世界坐标与文字快照；`verifyRoundTrip` 重新导入后
     用同一套解析逻辑重算并逐项断言（展签矩形、每个元素矩形、文字、锁定状态）。
