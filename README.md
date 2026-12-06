# 排练厅桌边控制页 · 快捷键配置器

多个排练厅共用一份桌边控制页，快捷键按 **全局 / 编辑区 / 列表** 三个范围分开管理。
本工具在浏览器里完成改键、冲突预检与效果演示，**零构建、零依赖**，直接打开 `index.html` 即可使用
（也可 `npm run serve` 后访问 http://localhost:8931）。

## 功能对照

| 需求 | 实现 |
| --- | --- |
| 内置命令 + 多范围，单键/组合键/两步序列 | `js/defaults.js` 内置 27 个命令（全局 8 / 编辑区 10 / 列表 9）与 3 个范围；录入弹窗支持捕获单键、带修饰键组合键与依次按下的两步序列（如 `Ctrl+K → Ctrl+0`、`G → G`） |
| 查看每范围生效绑定与来源 | 范围 Tab 下展示全部命令、当前绑定与来源标记：**默认 / 自定义 / 位移而来 / 未知命令** |
| 冲突预检 | `js/engine.js` 的 `analyze()` 区分：同范围重复绑定（error）、序列前缀歧义（error，具体指出单键命令与序列命令）、跨范围遮蔽（warning）、全局裸键与文本输入冲突（warning）、未知命令/非法绑定（error）。**互不重叠的编辑区与列表允许同键** |
| 位移 / 恢复默认 / 替代预览 / 确认后应用 | 冲突面板与每行操作均可发起；弹窗先预演「将替代哪些命令、应用后剩余冲突」，确认才写入 |
| 三区域演示 | 编辑区（富文本）、cue 列表、全局总控台。**输入法组字（`isComposing` / keyCode 229）期间不触发任何命令**；切换区域后只有对应范围（含全局链）响应 |
| 撤销/重做/导出 | 顶部按钮或 `Ctrl+Z` / `Ctrl+Shift+Z`（编辑区内保留浏览器原生撤销）；导出标准 v2 JSON |
| 导入异常隔离 | `js/import.js` 支持 v2 与 v1 老写法（`app/richtext/table` 范围名、`ctrl-k` 连字符、`esc/return` 旧键名）。逐项给出合法/提示/警告/异常与原因，异常项不进暂存配置，**当前配置在确认替换前完全不变**。内置样例见 `samples/legacy-config.json` |

## 范围模型

- `global` 全局：与编辑区、列表都重叠，聚焦在局部区域时局部绑定优先（遮蔽会以警告列出）
- `editor` 编辑区 与 `list` 列表：互不重叠，同键互不干扰（如两边都用 `Ctrl+D`）
- 全局范围里不带修饰键的打字键（如 `Space`）在可编辑目标中自动让位于文本输入，并给出警告

## 目录结构

```
index.html              页面入口
styles.css              样式
js/
  keys.js               按键规范化、老写法解析、展示
  defaults.js           内置命令、范围、默认绑定
  engine.js             冲突分析、变更预演、KeyDispatcher 运行时分发
  history.js            撤销/重做快照栈
  import.js             导入解析与异常报告
  sample-legacy.js      内置遗留样例兜底副本
  demo.js               三区域演示运行时
  ui.js                 配置界面
samples/legacy-config.json   v1 遗留样例（含未知命令、未知范围、坏键、空绑定）
tests/engine.test.cjs   引擎测试（node --test 风格断言，纯 Node 运行）
```

## 测试

```bash
npm test
# 或
node tests/engine.test.cjs
```

覆盖：按键解析与归一化、四类冲突检测、变更预演不可变性、导入分类（含遗留样例）、
撤销重做、运行时分发（两步序列、序列超时、组字拦截、范围隔离、重复键不执行）。

## 数据格式（导出 v2）

```json
{
  "version": 2,
  "app": "rehearsal-keyboard-configurator",
  "scopes": {
    "global": { "bindings": { "save": "Ctrl+S" } },
    "editor": { "bindings": { "bold": "Ctrl+B", "foldAll": "Ctrl+K Ctrl+0" } },
    "list":   { "bindings": { "jumpTop": "G G" } }
  }
}
```

配置同时保存在浏览器 `localStorage`，刷新不丢失；导入/导出用于跨排练厅分发。
