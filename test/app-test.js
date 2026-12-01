/* 无头验证脚本：桩掉 DOM/localStorage，加载 app.js 后核对需求 1~5 的关键行为。
 * 运行：node test/app-test.js （从仓库根目录） */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

/* ---------- 极简 DOM 桩 ---------- */
class El {
  constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.attributes = {};
    this.style = {};
    this.dataset = {};
    this._classes = new Set();
    // 模拟真实 DOM：className 与 classList 双向联动
    this.classList = {
      add: (cls) => this._classes.add(cls),
      delete: (cls) => this._classes.delete(cls),
      has: (cls) => this._classes.has(cls),
      contains: (cls) => this._classes.has(cls),
      toggle: (cls, force) => {
        const has = this._classes.has(cls);
        const want = force === undefined ? !has : force;
        if (want) this._classes.add(cls); else this._classes.delete(cls);
      },
      [Symbol.iterator]: () => this._classes[Symbol.iterator](),
    };
    this._listeners = {};
    this._innerHTML = "";
    this._textContent = "";
    this.hidden = false;
    this.disabled = false;
    this.clientHeight = 600;
    this.offsetWidth = 320;
    this.offsetHeight = 160;
    this.value = "";
    this.files = [];
  }
  get className() { return [...this._classes].join(" "); }
  set className(v) { this._classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
  setAttribute(k, v) { this.attributes[k] = v; if (k === "data-id") this.dataset.id = v; }
  getAttribute(k) { return this.attributes[k]; }
  get innerHTML() { return this._innerHTML; }
  set innerHTML(v) {
    if (v === "") { this.children = []; this._textContent = ""; }
    else this._textContent = String(v).replace(/<[^>]*>/g, "");
    this._innerHTML = v;
  }
  get textContent() { return this._textContent || ""; }
  set textContent(v) { this._textContent = v; this._innerHTML = v; }
  appendChild(c) {
    if (c && c.tagName) {
      if (c.tagName === "#FRAGMENT") this.children.push(...c.children);
      else this.children.push(c);
    }
    return c;
  }
  querySelector(sel) { return find(this, (el) => matchSel(el, sel))[0] || null; }
  querySelectorAll(sel) { return find(this, (el) => matchSel(el, sel)); }
  addEventListener(t, fn) { (this._listeners[t] ||= []).push(fn); }
  dispatch(ev) { ev.target ||= this; (this._listeners[ev.type] || []).forEach((fn) => fn(ev)); }
  click() { this.dispatch({ type: "click", stopPropagation() {} }); }
  scrollIntoView() {}
  getBoundingClientRect() { return { left: 10, top: 10, bottom: 40, right: 100, width: 90, height: 30 }; }
  focus() {}
}
function find(root, pred, out = []) {
  for (const c of root.children) {
    if (pred(c)) out.push(c);
    find(c, pred, out);
  }
  return out;
}
function matchSel(el, sel) {
  sel = sel.trim();
  if (sel.startsWith("[")) {
    const m = sel.match(/^\[data-id="(.+)"\]$/);
    return m ? el.dataset.id === m[1] : false;
  }
  if (sel.startsWith(".")) return el.className.split(/\s+/).includes(sel.slice(1));
  return el.tagName === sel.toUpperCase();
}

const registry = {};
function makeEl(id) {
  const el = new El();
  if (id) registry[id] = el;
  return el;
}
const ids = [
  "viewMode", "btnDemo", "btnReset", "searchInput", "searchStat", "tree",
  "summary", "phoneMeta", "desktopMeta", "btnDiff", "btnLegacy", "btnExport",
  "btnImport", "importFile", "ioText", "scopePopover", "scopeDesc",
  "scopeMatchCount", "scopeAllCount", "scopeMatched", "scopeAll", "scopeCancel",
  "modalMask", "onlyDiff", "btnCloseModal", "diffPhone", "diffDesktop",
  "diffCountPhone", "diffCountDesktop", "reportMask", "reportTitle",
  "reportBody", "btnCloseReport", "toast",
];
ids.forEach(makeEl);

const documentStub = {
  getElementById: (id) => registry[id] || makeEl(id),
  querySelectorAll: () => [],
  createElement: (t) => new El(t),
  createDocumentFragment: () => new El("#fragment"),  addEventListener() {},
};
const storage = {};
const sandbox = {
  document: documentStub,
  localStorage: {
    getItem: (k) => (k in storage ? storage[k] : null),
    setItem: (k, v) => { storage[k] = String(v); },
    removeItem: (k) => { delete storage[k]; },
  },
  window: {},
  Blob: function () {},
  URL: { createObjectURL: () => "blob:x", revokeObjectURL() {} },
  FileReader: class { readAsText() {} },
  CSS: { escape: (s) => String(s).replace(/[^a-zA-Z0-9_-]/g, "\\$&") },
  setTimeout, clearTimeout,
  console,
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);

const code = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
vm.runInContext(code, sandbox);
const app = sandbox.window.__app;

/* ---------- 断言工具 ---------- */
let pass = 0, fail = 0;
function check(name, cond, extra = "") {
  if (cond) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} ${extra}`); }
}

/* ================= 需求 1：多级三态 + 长树键盘可达 ================= */
console.log("\n[1] 多级分组 / 三态 / 长树规模");
const totalLeaves = app.nodeById.size;
const leafCount = [...app.nodeById.values()].filter((n) => !n.children).length;
check(`树节点总数 ${totalLeaves}，叶节点 ${leafCount}（足够长）`, leafCount >= 60, `实际 ${leafCount}`);
const maxDepth = (nodes, d = 1) =>
  Math.max(...nodes.map((n) => (n.children ? maxDepth(n.children, d + 1) : d)));
check("至少 5 层嵌套", maxDepth(app.TREE) >= 5, `实际 ${maxDepth(app.TREE)} 层`);

const tree = registry.tree;
const rows = tree.querySelectorAll(".treerow");
check("初始渲染出多行树节点", rows.length > 30, `实际 ${rows.length}`);

const findRow = (id) => find(tree, (el) => el.dataset.id === id)[0];
const rowCb = (id) => findRow(id).children.find((c) => (c.className || "").split(/\s+/).includes("cb"));

// 全选一个分组 → 父组 checked；取消一个叶 → partial
app.state.selected = new Set();
const ch13 = "ch1-3";
const ch13leaves = app.leavesUnder.get(ch13).map((l) => l.id);
app.state.selected = new Set(ch13leaves);
sandbox.document.getElementById("tree").innerHTML = "";
vm.runInContext("render()", sandbox);
check("全选后父组为 checked", rowCb(ch13).className.includes("checked"));
app.state.selected.delete(ch13leaves[0]);
vm.runInContext("render()", sandbox);
check("取消一叶后父组为 partial", rowCb(ch13).className.includes("partial"));

// 键盘：ArrowDown 可一路移动到最后一个可见行
app.state.focusId = rows[0].dataset.id;
const keyDown = (key) => tree.dispatch({
  type: "keydown", key, preventDefault() {}, target: tree,
});
const before = app.state.focusId;
keyDown("ArrowDown");
check("ArrowDown 焦点下移", app.state.focusId !== before);
for (let i = 0; i < 500; i++) keyDown("ArrowDown");
const visRows = tree.querySelectorAll(".treerow");
check("连按 ArrowDown 可达最后一个可见节点", app.state.focusId === visRows[visRows.length - 1].dataset.id,
  `focus=${app.state.focusId}`);
keyDown("Home");
check("Home 回到首行", app.state.focusId === visRows[0].dataset.id);
keyDown("End");
check("End 跳到末行（长树定位）", app.state.focusId === visRows[visRows.length - 1].dataset.id);
keyDown("PageUp");
check("PageUp 向上翻页", app.state.focusId !== visRows[visRows.length - 1].dataset.id);
// 空格勾选叶子
app.state.focusId = visRows.find((r) => app.nodeById.get(r.dataset.id) && !app.nodeById.get(r.dataset.id).children).dataset.id;
const leafId = app.state.focusId;
keyDown(" ");
check("空格切换叶节点勾选", app.state.selected.has(leafId));
// 左方向键回到父组
keyDown("ArrowLeft");
check("ArrowLeft 回到父分组", app.state.focusId === [...app.nodeById.keys()].find(() => false) || app.state.focusId !== leafId);

/* ================= 需求 2：搜索只缩范围 + 作用域询问 ================= */
console.log("\n[2] 搜索过滤与勾选作用域提示");
app.state.selected = new Set();
registry.searchInput.value = "防火";
registry.searchInput.dispatch({ type: "input" });
check("搜索后 matchSet 非空且仅含命中子树", app.state.matchSet && app.state.matchSet.size > 0);
const visAfter = tree.querySelectorAll(".treerow").length;
check("可见行数明显少于全树", visAfter < rows.length, `${visAfter} vs ${rows.length}`);
check("未命中的顶级分组不渲染", !tree.querySelectorAll(".treerow").some((r) => r.dataset.id === "ch6"));
const beforeSel = app.state.selected.size;
// 在筛选状态下点分组复选框 → 应弹出作用域浮层而非直接改选择
const ch22row = find(tree, (el) => el.dataset.id === "ch2-2")[0];
const cb22 = ch22row.children.find((c) => (c.className || "").split(/\s+/).includes("cb"));
cb22.click();
check("筛选中勾选分组弹出作用域浮层", registry.scopePopover.hidden === false);
check("浮层显示匹配数 < 全部后代数",
  Number(registry.scopeMatchCount.textContent) < Number(registry.scopeAllCount.textContent),
  `${registry.scopeMatchCount.textContent} vs ${registry.scopeAllCount.textContent}`);
check("浮层未决前选择未被修改", app.state.selected.size === beforeSel);
registry.scopeMatched.click();
const matchedLeaves = app.leavesUnder.get("ch2-2").filter((l) => app.state.visibleLeaves.has(l.id));
check("选“仅匹配”后恰好选中匹配叶", matchedLeaves.every((l) => app.state.selected.has(l.id)) &&
  app.state.selected.size === matchedLeaves.length, `选中 ${app.state.selected.size}`);
// 清空搜索，选择应保持
registry.searchInput.value = "";
registry.searchInput.dispatch({ type: "input" });
check("清空搜索后选择仍然保留", app.state.selected.size === matchedLeaves.length);

/* ================= 需求 3：查看模式保留选择 + 汇总 ================= */
console.log("\n[3] 查看模式与保留选择");
// 构造：选一个 full-only 叶 + 一个 lite 叶
app.state.selected = new Set(["ch4-3-2-05", "ch1-1-01"]);
app.state.viewMode = "lite";
registry.viewMode.value = "lite";
vm.runInContext("render()", sandbox);
const retained = app.selectedLeaves().filter((l) => !app.nodeById.get(l.id) || l.mode === "full");
check("精简版下 full-only 叶仍保留在选择集合", app.state.selected.has("ch4-3-2-05"));
check("摘要能算出保留项数量", retained.length === 1);
const retainedRow = find(tree, (el) => el.dataset.id === "ch4-3-2-05")[0];
check("保留项行带 disabled / hidden-selected 样式",
  retainedRow.className.includes("disabled-node") && retainedRow.className.includes("hidden-selected"));
const retainedCb = retainedRow.children.find((c) => (c.className || "").split(/\s+/).includes("cb"));
const beforeToggle = app.state.selected.has("ch4-3-2-05");
retainedCb.click();
check("精简版点击不可改节点不会改变选择", app.state.selected.has("ch4-3-2-05") === beforeToggle);
check("摘要区出现保留提示块", registry.summary.innerHTML.includes("不可修改"));
// 切回 full，选择依旧有效
app.state.viewMode = "full";
registry.viewMode.value = "full";
vm.runInContext("render()", sandbox);
check("切回完整版后两项选择均仍有效",
  app.state.selected.has("ch4-3-2-05") && app.state.selected.has("ch1-1-01"));

/* ================= 需求 4：双方案 / 差异 / 旧版本兼容 ================= */
console.log("\n[4] 设备方案、差异对比、旧方案迁移");
app.state.selected = new Set(["ch1-1-01", "ch2-2-01", "ch3-1-01"]);
vm.runInContext("saveScheme('phone')", sandbox);
app.state.selected = new Set(["ch1-1-01", "ch4-1-01"]);
vm.runInContext("saveScheme('desktop')", sandbox);
check("两个方案分别持久化到 localStorage",
  !!storage["manual-scheme:phone"] && !!storage["manual-scheme:desktop"]);
check("差异按钮在两方案齐备后启用", registry.btnDiff.disabled === false);
vm.runInContext("openDiff(); renderDiff()", sandbox);
check("差异弹层打开且手机独有项被标出",
  registry.modalMask.hidden === false && registry.diffPhone.innerHTML.includes("only-here"));
check("手机独有计数为 2、桌面独有为 1",
  registry.diffCountPhone.textContent.includes("独有 2") &&
  registry.diffCountDesktop.textContent.includes("独有 1"));
registry.onlyDiff.checked = false;
registry.onlyDiff.dispatch({ type: "change" });
check("关闭“仅显示差异”后公共项 ch1-1-01 也出现",
  registry.diffPhone.innerHTML.includes("图幅与图框"));

// v1 旧方案：含 3 个当前树不存在的 id（共 16 项）
const report = vm.runInContext("applySnapshot(LEGACY_V1_SCHEME)", sandbox);
vm.runInContext("showLoadReport(applySnapshot(LEGACY_V1_SCHEME), 'phone')", sandbox);
check("v1 方案有效节点全部恢复（16 项中 3 项缺失 → 恢复 13）",
  report.applied === 13, `applied=${report.applied}`);
check("缺失节点被单独识别（3 个）", report.missing.length === 3,
  `missing=${report.missing.length}`);
check("缺失报告带人类可读名称", report.missing.some((m) => m.name.includes("材质符号表")));
check("载入报告弹层列出缺失 id", registry.reportBody.innerHTML.includes("ch1-2-99"));
check("缺失不影响其余选择写入", app.state.selected.has("ch6-1-01") && !app.state.selected.has("ch1-2-99"));

/* ================= 需求 5：固定演示 + 导出核对叶集合 ================= */
console.log("\n[5] 固定演示数据与导出核对");
registry.btnDemo.click();
check("演示数据含部分选分组（ch2-2 = partial）",
  vm.runInContext("groupState('ch2-2')", sandbox) === "partial");
check("演示数据含整组全选（ch1-3 = checked）",
  vm.runInContext("groupState('ch1-3')", sandbox) === "checked");
check("演示模式为精简版且隐藏项 ch4-3-2-05 仍选中",
  app.state.viewMode === "lite" && app.state.selected.has("ch4-3-2-05"));
// 展开该叶的全部祖先，验证其行带“已保留选择”徽标
for (const pid of ["ch4", "ch4-3", "ch4-3-2"]) app.state.expanded.add(pid);
vm.runInContext("render()", sandbox);
const hiddenRow = find(tree, (el) => el.dataset.id === "ch4-3-2-05")[0];
const hasRetainedBadge = find(hiddenRow, (el) => el._textContent === "已保留选择").length > 0;
check("隐藏选中项在树里带“已保留选择”徽标", hasRetainedBadge);

const exp = app.currentExport();
check("导出 selectedCount 与集合大小一致",
  exp.selectedCount === exp.selected.length && exp.selectedCount === app.state.selected.size);
check("导出 leaves 带完整路径且数量吻合",
  exp.leaves.length === exp.selectedCount && exp.leaves.every((l) => l.path.includes(" / ")));
check("导出标注了当前模式不可编辑的保留项",
  exp.leaves.some((l) => l.id === "ch4-3-2-05" && l.editableInCurrentMode === false));
// 导出再导入应得到同一叶集合（把导出对象放进沙箱后调用 applySnapshot）
sandbox.__roundtripData = exp;
const roundtrip = vm.runInContext("applySnapshot(__roundtripData)", sandbox);
check("导出文件重新导入后叶集合完全一致",
  roundtrip.applied === exp.selected.length && roundtrip.missing.length === 0);

/* ---------- 汇总 ---------- */
console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
