/* 端到端测试：通过 Chrome DevTools Protocol 驱动真实浏览器。
   用法：
   1. 以调试端口启动 Chrome：
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
        --headless --disable-gpu --no-sandbox --remote-debugging-port=9222 \
        --user-data-dir=/tmp/cdp-profile about:blank
   2. node tests/e2e.cdp.js
*/
const CP_PORT = 9222;
const BASE = "http://localhost:8765/index.html";

async function httpJson(path) {
  const res = await fetch(`http://127.0.0.1:${CP_PORT}${path}`);
  return res.json();
}

async function main() {
  const tabs = await httpJson("/json");
  const tab = tabs.find(t => t.type === "page");
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise(r => (ws.onopen = r));

  let msgId = 0;
  const pending = new Map();
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m);
      pending.delete(m.id);
    }
  };
  function send(method, params = {}) {
    const id = ++msgId;
    return new Promise(resolve => {
      pending.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  const evalJs = async expression => {
    const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) {
      throw new Error("JS 异常: " + JSON.stringify(r.result.exceptionDetails));
    }
    return r.result.result.value;
  };

  async function waitFor(fn, timeoutMs = 4000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (await fn()) return true;
      await new Promise(r => setTimeout(r, 100));
    }
    throw new Error("waitFor 超时");
  }

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Network.setCacheDisabled", { cacheDisabled: true });
  // 干净起点：清掉持久化状态
  await send("Storage.clearDataForOrigin", { origin: "http://localhost:8765", storageTypes: "local_storage" });
  await send("Page.navigate", { url: BASE });
  await new Promise(r => setTimeout(r, 1200));

  const results = [];
  function check(name, cond, extra = "") {
    results.push({ name, ok: !!cond, extra });
    console.log((cond ? "  ✓ " : "  ✗ ") + name + (extra ? ` — ${extra}` : ""));
  }

  // 1. 初始布局：两个窗格
  check("初始渲染 2 个窗格", (await evalJs(`document.querySelectorAll('.pane').length`)) === 2);
  check("初始有 1 条分界", (await evalJs(`document.querySelectorAll('.splitter').length`)) === 1);

  // 2. 先在初始两个窗格上滚到不同位置，验证独立阅读位置
  const firstTwo = await evalJs(`Tree.collectLeaves(State.state.root).map(l => l.id)`);
  await waitFor(() => evalJs(`
    [...document.querySelectorAll('.doc-scroll')].every(d => d.scrollHeight > d.clientHeight + 50)
  `));
  await evalJs(`(() => {
    const d0 = document.querySelector('.doc-scroll[data-leaf-id="${firstTwo[0]}"]');
    const d1 = document.querySelector('.doc-scroll[data-leaf-id="${firstTwo[1]}"]');
    d0.scrollTop = 500; d0.dispatchEvent(new Event('scroll'));
    d1.scrollTop = 120; d1.dispatchEvent(new Event('scroll'));
  })()`);
  await new Promise(r => setTimeout(r, 400));
  const tops = await evalJs(`Tree.collectLeaves(State.state.root).map(l => [l.id, l.scrollTop])`);
  const top0 = tops.find(t => t[0] === firstTwo[0])[1];
  const top1 = tops.find(t => t[0] === firstTwo[1])[1];
  check("窗格阅读位置各自独立", top0 === 500 && top1 === 120, JSON.stringify(tops));

  // 3. 横向拆分选中窗格 -> 3 个窗格（历史快照在滚动之后建立，含阅读位置）
  await evalJs(`document.getElementById('btn-split-row').click()`);
  await new Promise(r => setTimeout(r, 250));
  check("横拆后 3 个窗格", (await evalJs(`document.querySelectorAll('.pane').length`)) === 3);
  check("横拆产生 row split", (await evalJs(`Tree.countByType(State.state.root).split`)) === 2);

  // 4. 撤销拆分：回到 2 窗格，结构、选中窗格与阅读位置一并恢复
  await evalJs(`document.getElementById('btn-undo').click()`);
  await new Promise(r => setTimeout(r, 350));
  const afterUndo = await evalJs(`({
    panes: document.querySelectorAll('.pane').length,
    tops: Tree.collectLeaves(State.state.root).map(l => [l.id, l.scrollTop])
  })`);
  check("撤销后回到 2 窗格", afterUndo.panes === 2);
  const u0 = afterUndo.tops.find(t => t[0] === firstTwo[0])[1];
  const u1 = afterUndo.tops.find(t => t[0] === firstTwo[1])[1];
  check("撤销恢复阅读位置", u0 === 500 && u1 === 120, JSON.stringify(afterUndo.tops));
  check("撤销栈清空后按钮禁用", (await evalJs(`document.getElementById('btn-undo').disabled`)) === true);

  // 5. 材料切换
  await evalJs(`(() => {
    const sel = document.querySelector('.pane.selected select[data-action="switch-material"]');
    sel.value = 'mat-sec'; sel.dispatchEvent(new Event('change', {bubbles:true}));
  })()`);
  await new Promise(r => setTimeout(r, 200));
  check("窗格可切换材料", (await evalJs(`Tree.findNode(State.state.root, State.state.selectedLeafId).materialId`)) === "mat-sec");

  // 6. 合并：打开对话框，选择保留第一侧
  await evalJs(`document.getElementById('btn-merge').click()`);
  await new Promise(r => setTimeout(r, 150));
  check("合并对话框出现", (await evalJs(`!document.getElementById('merge-modal').classList.contains('hidden')`)) === true);
  check("对话框给出 2 个保留选项", (await evalJs(`document.querySelectorAll('.merge-option').length`)) === 2);
  await evalJs(`document.querySelectorAll('.merge-option')[0].click()`);
  await new Promise(r => setTimeout(r, 250));
  const merged = await evalJs(`({
    panes: document.querySelectorAll('.pane').length,
    closed: State.state.closedPanes.length,
    badge: document.getElementById('closed-count').textContent
  })`);
  check("合并后剩 1 个窗格", merged.panes === 1, JSON.stringify(merged));
  check("未保留材料进入回收站", merged.closed === 1 && merged.badge === "1");

  // 7. 回收站恢复
  await evalJs(`document.querySelector('#closed-list button').click()`);
  await new Promise(r => setTimeout(r, 250));
  check("恢复后窗格重新出现", (await evalJs(`document.querySelectorAll('.pane').length`)) === 2);
  check("回收站清空", (await evalJs(`State.state.closedPanes.length`)) === 0);

  // 8. 纵向拆分 + 拖放移动（直接调用模型，再校验 DOM 结构）
  await evalJs(`App.splitSelected('col')`);
  await new Promise(r => setTimeout(r, 200));
  const beforeMove = await evalJs(`Tree.countByType(State.state.root)`);
  const ids = await evalJs(`Tree.collectLeaves(State.state.root).map(l => l.id)`);
  await evalJs(`App.movePane('${ids[0]}', '${ids[1]}', 'left')`);
  await new Promise(r => setTimeout(r, 250));
  const afterMove = await evalJs(`Tree.countByType(State.state.root)`);
  check("拖放移动后窗格数量不变", beforeMove.leaf === afterMove.leaf, `${beforeMove.leaf} -> ${afterMove.leaf}`);
  check("移动后仍可撤销", (await evalJs(`State.canUndo()`)) === true);

  // 9. 折叠：把根 split 标记 collapsed，渲染为标签栈
  await evalJs(`(() => {
    State.state.root.collapsed = true;
    State.state.root.activeTab = Tree.collectLeaves(State.state.root)[0].id;
    Render.render({preserveCollapse:true});
  })()`);
  await new Promise(r => setTimeout(r, 200));
  const tabInfo = await evalJs(`({
    tabs: document.querySelectorAll('.tab-item').length,
    leavesInTree: Tree.collectLeaves(State.state.root).length,
    visiblePanes: document.querySelectorAll('.pane').length
  })`);
  check("折叠后显示标签且树结构不丢", tabInfo.tabs === tabInfo.leavesInTree && tabInfo.visiblePanes === 1, JSON.stringify(tabInfo));
  // 标签切换
  const tabLeafIds = await evalJs(`[...document.querySelectorAll('.tab-item')].map(t => t.dataset.leafId)`);
  await evalJs(`document.querySelectorAll('.tab-item')[1].click()`);
  await new Promise(r => setTimeout(r, 250));
  const activeTab = await evalJs(`document.querySelector('.tab-item.active').dataset.leafId`);
  check("折叠标签可切换", activeTab === tabLeafIds[1], `${activeTab} === ${tabLeafIds[1]}`);
  // 解除折叠按原结构展开
  await evalJs(`(() => {
    State.state.root.collapsed = false;
    Render.render();
  })()`);
  await new Promise(r => setTimeout(r, 300));
  check("解除折叠恢复全部窗格", (await evalJs(`document.querySelectorAll('.pane').length`)) === tabInfo.leavesInTree);

  // 10. 跟随滚动 + 断点
  await evalJs(`(() => {
    const lock = document.getElementById('scroll-lock');
    lock.checked = true; lock.dispatchEvent(new Event('change'));
  })()`);
  await new Promise(r => setTimeout(r, 200));
  // 切到安全材料，再滚动到 s-5；安全清单含 s-5，用一个缺 s-5 的材料制造断点
  await evalJs(`(() => {
    const leaves = Tree.collectLeaves(State.state.root);
    leaves[0].materialId = 'mat-qa';  // QA 缺 s-5
    leaves[1] && (leaves[1].materialId = 'mat-prd');
    State.persist(); Render.render();
  })()`);
  await new Promise(r => setTimeout(r, 400));
  await evalJs(`(() => {
    const doc = document.querySelectorAll('.doc-scroll')[1];
    const h = doc.querySelector('h2[data-section-id="s-5"]');
    doc.scrollTop = h.offsetTop - doc.offsetTop;
    doc.dispatchEvent(new Event('scroll'));
  })()`);
  await new Promise(r => setTimeout(r, 700));
  const bp = await evalJs(`[...document.querySelectorAll('.doc-scroll')].map(d => d.classList.contains('breakpoint'))`);
  check("缺少小节的窗格出现断点标记", bp.some(Boolean), JSON.stringify(bp));
  const synced = await evalJs(`
    const docs = [...document.querySelectorAll('.doc-scroll')];
    docs.filter(d => !d.classList.contains('breakpoint')).every(d => {
      const leaf = Tree.findNode(State.state.root, d.dataset.leafId);
      return leaf.sectionId === 's-5';
    })
  `);
  check("其余窗格对齐到同一小节 s-5", synced === true);
  await evalJs(`(() => {
    const lock = document.getElementById('scroll-lock');
    lock.checked = false; lock.dispatchEvent(new Event('change'));
  })()`);

  // 11. 旧版预设导入（含失效材料）
  const preset = JSON.stringify({
    layout: { type: "split", parts: [
      { doc: { id: "prd", name: "需求文档" } },
      { doc: { id: "gone", name: "已下线材料X" } }
    ] }
  });
  const importResult = await evalJs(`(function(){
    const r = Legacy.parsePresetText(${JSON.stringify(preset)});
    return { missing: r.missing, leaves: Tree.collectLeaves(r.root).length, mat: Tree.collectLeaves(r.root)[0].materialId };
  })()`);
  check("旧版预设别名识别成功", importResult.mat === "mat-prd", JSON.stringify(importResult));
  check("失效材料列出名称", importResult.missing[0] === "已下线材料X", JSON.stringify(importResult.missing));

  // 12. 持久化：localStorage 含完整树与折叠状态
  const saved = await evalJs(`(function(){
    const s = JSON.parse(localStorage.getItem('pane-reader-state-v1'));
    return { hasRoot: !!s.root, leaves: Tree.collectLeaves(s.root).length, lock: s.scrollLock, closed: s.closedPanes.length };
  })()`);
  check("布局已写入 localStorage", saved.hasRoot && saved.leaves >= 2, JSON.stringify(saved));

  // 13. 刷新恢复
  await send("Page.navigate", { url: BASE });
  await new Promise(r => setTimeout(r, 1200));
  const afterReload = await evalJs(`({
    panes: document.querySelectorAll('.pane').length,
    lock: document.getElementById('scroll-lock').checked,
    storedLeaves: Tree.collectLeaves(State.state.root).length
  })`);
  check("刷新后布局恢复", afterReload.panes === saved.leaves, JSON.stringify(afterReload));
  check("刷新后锁定状态恢复", afterReload.lock === false);

  // 14. 键盘快捷键：Alt+H 拆分
  const beforeKey = await evalJs(`document.querySelectorAll('.pane').length`);
  await send("Input.dispatchKeyEvent", {
    type: "keyDown", key: "h", code: "KeyH", windowsVirtualKeyCode: 72, modifiers: 1
  });
  await send("Input.dispatchKeyEvent", {
    type: "keyUp", key: "h", code: "KeyH", windowsVirtualKeyCode: 72, modifiers: 1
  });
  await new Promise(r => setTimeout(r, 300));
  const afterKey = await evalJs(`document.querySelectorAll('.pane').length`);
  check("Alt+H 键盘拆分生效", afterKey === beforeKey + 1, `${beforeKey} -> ${afterKey}`);

  // 15. 窄宽自动折叠：缩小窗口
  await send("Emulation.setDeviceMetricsOverride", { width: 360, height: 800, deviceScaleFactor: 1, mobile: false });
  await new Promise(r => setTimeout(r, 500));
  const narrow = await evalJs(`({
    tabs: document.querySelectorAll('.tab-item').length,
    collapsedSplits: (function(){let n=0;(function w(x){if(x.type==='split'){if(x.collapsed)n++;x.children.forEach(w);}})(State.state.root);return n;})()
  })`);
  check("窗口缩窄时自动折叠为标签", narrow.tabs > 0 && narrow.collapsedSplits > 0, JSON.stringify(narrow));
  await send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });
  await new Promise(r => setTimeout(r, 600));
  const wide = await evalJs(`document.querySelectorAll('.pane').length`);
  check("变宽后按原结构展开", wide === afterKey, `panes=${wide}`);

  // 16. 纵向拆分（Alt+V）产生 col split
  const colBefore = await evalJs(`document.querySelectorAll('.pane').length`);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "v", code: "KeyV", windowsVirtualKeyCode: 86, modifiers: 1 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "v", code: "KeyV", windowsVirtualKeyCode: 86, modifiers: 1 });
  await new Promise(r => setTimeout(r, 300));
  const colInfo = await evalJs(`({
    panes: document.querySelectorAll('.pane').length,
    hasCol: (function(){let f=false;(function w(n){if(n.type==='split'&&n.direction==='col')f=true;if(n.type==='split')n.children.forEach(w);})(State.state.root);return f;})()
  })`);
  check("Alt+V 纵向拆分生效", colInfo.panes === colBefore + 1 && colInfo.hasCol, JSON.stringify(colInfo));

  // 17. 键盘调整分界：Alt+Shift+方向键改变选中窗格所在 split 的 ratio
  const splitMeta = await evalJs(`(function(){
    const loc = Tree.findParent(State.state.root, State.state.selectedLeafId);
    return { id: loc.parent.id, dir: loc.parent.direction };
  })()`);
  const ratioBefore = await evalJs(`Tree.findNode(State.state.root, '${splitMeta.id}').ratio`);
  // 按 split 方向选择有效按键：row 用左右、col 用上下
  // CDP 修饰位实测：Alt=1、Ctrl=2、Meta=4、Shift=8，Alt+Shift = 9
  const adjustKey = splitMeta.dir === "row"
    ? { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 }
    : { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 };
  await send("Input.dispatchKeyEvent", { type: "keyDown", ...adjustKey, modifiers: 9 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", ...adjustKey, modifiers: 9 });
  await new Promise(r => setTimeout(r, 300));
  const ratioAfter = await evalJs(`Tree.findNode(State.state.root, '${splitMeta.id}').ratio`);
  check("Alt+Shift+方向键调整分界比例", Math.abs(ratioAfter - ratioBefore) > 0.01,
    `${splitMeta.dir} ${ratioBefore} -> ${ratioAfter}`);

  // 18. 方向键切换选中窗格（若存在几何上相邻的窗格则应切换；否则保持不变也合法）
  const selBefore = await evalJs(`State.state.selectedLeafId`);
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39, modifiers: 1 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39, modifiers: 1 });
  await new Promise(r => setTimeout(r, 200));
  const selAfter = await evalJs(`State.state.selectedLeafId`);
  const panesCount = await evalJs(`document.querySelectorAll('.pane').length`);
  const changedOrAlone = selAfter !== selBefore || panesCount === 1;
  check("Alt+方向键响应窗格切换", changedOrAlone,
    selAfter === selBefore ? "无相邻窗格，保持当前选择" : `${String(selBefore).slice(0,6)} -> ${String(selAfter).slice(0,6)}`);

  // 19. 小节下拉跳转
  const jumpLeaf = await evalJs(`State.state.selectedLeafId`);
  await evalJs(`(() => {
    const pane = document.querySelector('.pane[data-leaf-id="${jumpLeaf}"]');
    const sel = pane.querySelector('select[data-action="jump-section"]');
    sel.value = 's-2'; sel.dispatchEvent(new Event('change', {bubbles:true}));
  })()`);
  await new Promise(r => setTimeout(r, 300));
  const jumpLeafModel = await evalJs(`Tree.findNode(State.state.root, '${jumpLeaf}').sectionId`);
  check("小节下拉可跳转并记录位置", jumpLeafModel === "s-2", jumpLeafModel);

  // 20. 导入解析链路（含失效材料报告；文件选择 + FileReader 由浏览器原生承载）
  const presetJson = JSON.stringify({ layout: { type: "split", parts: [
    { doc: { id: "ops" } }, { doc: { id: "dead", name: "失效材料Y" } }
  ] } });
  const importDirect = await evalJs(`(function(){
    const r = Legacy.parsePresetText(${JSON.stringify(presetJson)});
    State.pushHistory();
    State.state.root = r.root;
    State.state.selectedLeafId = Tree.collectLeaves(r.root)[0].id;
    return { missing: r.missing, mat: Tree.collectLeaves(r.root)[0].materialId };
  })()`);
  check("导入链路识别别名并报告失效材料", importDirect.mat === "mat-ops" && importDirect.missing[0] === "失效材料Y", JSON.stringify(importDirect));

  ws.close();
  const failed = results.filter(r => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  if (failed.length) process.exit(1);
}

main().catch(err => { console.error(err); process.exit(1); });
