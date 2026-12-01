/* 浏览器内冒烟脚本：通过 Chrome headless 加载真实 index.html，
 * 在真实 DOM 上执行与 Node 桩测试一致的关键断言。 */
(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const results = [];
  const check = (name, cond) => results.push([name, !!cond]);
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => [...document.querySelectorAll(sel)];

  await sleep(200); // 等初始 render

  // 1. 树规模与三态
  check("真实 DOM 渲染出 30+ 行", $$(".treerow").length > 30);
  check("存在 5 层深度的节点 id", !!document.querySelector('[data-id="ch2-2-1-1-01"]'));

  // 全选 ch1-3 → checked；删一叶 → partial
  window.__app.state.selected = new Set(window.__app.leavesUnder.get("ch1-3").map((l) => l.id));
  window.__app.state.expanded.add("ch1");
  window.__app.render?.();
  // render 未挂到 __app，用内部方式：直接操作后派发
  // __app 暴露的是 state 等，render 是闭包函数，这里改用点击复选框验证
  window.__app.state.selected = new Set();
  const cb = (id) => $(`[data-id="${id}"] .cb`);
  check("初始 ch1-3 非选中", !cb("ch1-3").classList.contains("checked"));
  cb("ch1-3").click();
  check("点击父组复选框后全选", cb("ch1-3").classList.contains("checked"));
  const firstLeaf = window.__app.leavesUnder.get("ch1-3")[0];
  $(`[data-id="${firstLeaf.id}"] .cb`).click();
  check("取消一叶后父组变 partial", cb("ch1-3").classList.contains("partial"));

  // 键盘导航：ArrowDown 移动焦点
  const tree = $("#tree");
  tree.focus();
  const before = document.querySelector(".treerow.focused")?.dataset.id;
  tree.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
  const after = document.querySelector(".treerow.focused")?.dataset.id;
  check("ArrowDown 改变焦点", before !== after);
  // End 跳到最后
  tree.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }));
  const rows = $$(".treerow");
  check("End 跳到最后一个可见行", document.querySelector(".treerow.focused")?.dataset.id === rows[rows.length - 1].dataset.id);

  // 2. 搜索 + 作用域浮层（先清空前面三态测试留下的选择）
  window.__app.state.selected = new Set();
  const si = $("#searchInput");
  si.value = "防火";
  si.dispatchEvent(new Event("input", { bubbles: true }));
  check("搜索后行数减少", $$(".treerow").length < rows.length);
  const cb22 = cb("ch2-2");
  check("搜索中分组复选框存在", !!cb22);
  cb22.click();
  check("弹出作用域浮层", !$("#scopePopover").hidden);
  const matchN = Number($("#scopeMatchCount").textContent);
  const allN = Number($("#scopeAllCount").textContent);
  check("浮层匹配数 < 全部数", matchN < allN);
  $("#scopeMatched").click();
  const visLeaves = window.__app.state.visibleLeaves;
  const matched = window.__app.leavesUnder.get("ch2-2").filter((l) => visLeaves.has(l.id));
  check("仅匹配作用域生效", matched.every((l) => window.__app.state.selected.has(l.id)));
  const pickedBeforeClear = window.__app.state.selected.size;
  check("仅匹配后选中数等于匹配叶数", pickedBeforeClear === matched.length);
  si.value = "";
  si.dispatchEvent(new Event("input", { bubbles: true }));
  check("清空搜索选择保留", window.__app.state.selected.size === pickedBeforeClear);

  // 无命中空状态
  si.value = "一个绝对不存在的关键词zzzz";
  si.dispatchEvent(new Event("input", { bubbles: true }));
  check("无命中显示空状态提示", $("#tree").textContent.includes("没有与"));
  si.value = "";
  si.dispatchEvent(new Event("input", { bubbles: true }));

  // render 重建 DOM 后键盘焦点保持
  tree.focus();
  tree.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
  check("键盘操作后焦点仍在树容器", document.activeElement === tree);

  // 3. 查看模式保留
  window.__app.state.selected = new Set(["ch4-3-2-05", "ch1-1-01"]);
  $("#viewMode").value = "lite";
  $("#viewMode").dispatchEvent(new Event("change", { bubbles: true }));
  check("精简版 full-only 叶仍选中", window.__app.state.selected.has("ch4-3-2-05"));
  check("保留项行有 hidden-selected 类",
    $(`[data-id="ch4-3-2-05"]`).classList.contains("hidden-selected"));
  check("摘要出现保留提示", $("#summary").innerHTML.includes("不可修改"));
  $(`[data-id="ch4-3-2-05"] .cb`).click();
  check("点击不可改项不改变选择", window.__app.state.selected.has("ch4-3-2-05"));
  $("#viewMode").value = "full";
  $("#viewMode").dispatchEvent(new Event("change", { bubbles: true }));

  // 4. 方案保存/差异/旧方案
  window.__app.state.selected = new Set(["ch1-1-01", "ch2-2-01", "ch3-1-01"]);
  // 通过真实按钮
  $('[data-save="phone"]').click();
  window.__app.state.selected = new Set(["ch1-1-01", "ch4-1-01"]);
  $('[data-save="desktop"]').click();
  check("差异按钮已启用", !$("#btnDiff").disabled);
  $("#btnDiff").click();
  check("差异弹层打开", !$("#modalMask").hidden);
  check("手机独有 2 项", $("#diffCountPhone").textContent.includes("独有 2"));
  $("#btnCloseModal").click();
  // v1 旧方案
  $("#btnLegacy").click();
  check("缺失报告弹层出现 ch1-2-99", $("#reportBody").innerHTML.includes("ch1-2-99"));
  check("报告列出 3 个缺失", $("#reportBody").innerHTML.includes("找不到的节点（3"));
  check("有效节点已恢复", window.__app.state.selected.has("ch6-1-01"));
  $("#btnCloseReport").click();

  // 5. 演示数据 + 导出
  $("#btnDemo").click();
  check("演示模式为 lite", window.__app.state.viewMode === "lite");
  check("隐藏项仍选中", window.__app.state.selected.has("ch4-3-2-05"));
  const exp = window.__app.currentExport();
  check("导出叶集合非空且带路径", exp.leaves.length > 0 && exp.leaves[0].path.includes(" / "));
  check("导出标注不可编辑保留项",
    exp.leaves.some((l) => l.id === "ch4-3-2-05" && l.editableInCurrentMode === false));

  const failed = results.filter(([, ok]) => !ok);
  console.log("BROWSER_SMOKE " + (failed.length === 0 ? "ALL_PASS" : "FAIL") +
    " (" + results.length + " checks, " + failed.length + " failed)");
  for (const [name, ok] of results) if (!ok) console.log("  FAIL: " + name);
  document.title = failed.length === 0 ? "SMOKE_PASS" : "SMOKE_FAIL";
})();
