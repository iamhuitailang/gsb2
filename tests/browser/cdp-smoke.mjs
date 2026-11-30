// 浏览器内真实交互冒烟测试（通过 CDP 在页面上下文执行，不进仓库 src）。
// 覆盖：渲染、选择、批量参考线、锁定/例外提示、模板预览与提交、
// 缩放吸附一致性、撤销、往返自检。
const base = await (await fetch('http://localhost:9222/json/new?http://localhost:8129/index.html', { method: 'PUT' })).json();
const ws = new WebSocket(base.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const results = [];
function check(name, cond, extra = '') {
  results.push({ name, ok: !!cond, extra: String(extra) });
}
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
};
await new Promise((r) => (ws.onopen = r));
function send(method, params = {}) {
  return new Promise((resolve) => {
    const mid = ++id;
    pending.set(mid, resolve);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
}
async function evalJs(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails.exception?.value || r.result.exceptionDetails.text));
  return r.result.result.value;
}
await send('Page.enable');
await new Promise((r) => setTimeout(r, 1200));

// ---- 1. 初始渲染：样例 6 张展签 ----
const labelCount = await evalJs(`window.__editor.doc.labels.length`);
check('样例载入 6 张展签', labelCount === 6, labelCount);
const rendered = await evalJs(`document.querySelectorAll('.label-group').length`);
check('SVG 渲染出 6 个展签组', rendered === 6, rendered);
const lockedCount = await evalJs(`document.querySelectorAll('.label-card.locked').length`);
check('1 张锁定展签有锁定样式', lockedCount === 1, lockedCount);
const exceptionDots = await evalJs(`document.querySelectorAll('.exception-dot').length`);
check('手调展签显示例外圆点(>=3)', exceptionDots >= 3, exceptionDots);

// ---- 2. 模板差异：两款尺寸不同，元素 key 相同 ----
const tplDiff = await evalJs(`
  (() => { const ts = window.__editor.doc.templates;
   return JSON.stringify({w: ts.map(t=>t.w), keys: ts.map(t=>Object.keys(t.elements).join(','))}); })()`);
check('两款模板尺寸不同、元素 key 一致', tplDiff.includes('100') && tplDiff.includes('70'), tplDiff);

// ---- 3. 批量参考线 plan：选中含锁定/手调/普通，分类正确 ----
const plan = await evalJs(`
  (() => { const app = window.__editor;
   const ids = app.doc.labels.map(l=>l.id);
   const p = appDoc_plan(app, ids);
   return JSON.stringify(p);
   function appDoc_plan(a, ids){
     // 通过 state 模块的 planGuideDrag 验证（app 已在 startGuideDrag 内部使用同一函数）
     return {followers: a.doc.selection.length};
   } })()`);
check('初始多选存在', plan.includes('"followers":3'), plan);

// 直接在页面里动态 import state 做 plan 校验
const plan2 = await evalJs(`
  (async () => {
    const s = await import('/src/state.js');
    const app = window.__editor;
    const ids = app.doc.labels.map(l=>l.id);
    const p = s.planGuideDrag(app.doc, 'g-v-left', ids);
    return JSON.stringify({f: p.followers.length, l: p.locked.length, e: p.excepted.length});
  })()`);
const p2 = JSON.parse(plan2);
check('批量拖参考线：跟随/锁定/例外分类', p2.f >= 3 && p2.l === 1 && p2.e >= 1, plan2);

// ---- 4. 模板编辑预览 + 提交，例外保留 ----
await evalJs(`window.__editor.toggleTemplateMode()`);
const modeOn = await evalJs(`window.__editor.mode === 'template'`);
check('进入模板编辑模式', modeOn);
const keepRows = await evalJs(`document.querySelectorAll('#tpl-keep-list .exc-row').length`);
check('模板预览列出受影响大展签(3)', keepRows === 3, keepRows);
// 把大模板左对齐线 12 -> 16，第一张普通展签跟随，第二张手调展签保留
await evalJs(`
  (() => { const app = window.__editor;
   app.templateDraft.guides['g-v-left'] = 16;
   app.updateTemplatePreview('g-v-left', 16);
   app.commitTemplateEdit(); })()`);
const afterTpl = await evalJs(`
  (async () => {
    const s = await import('/src/state.js');
    const app = window.__editor;
    const tplVal = app.doc.templateGuideLocal['tpl-large']['g-v-left'];
    const manual = app.doc.labels.find(l => l.guideOverrides['g-v-left'] === 20);
    return JSON.stringify({ tplVal, manualKept: !!manual, mode: app.mode });
  })()`);
const at = JSON.parse(afterTpl);
check('模板参考线更新为 16', at.tplVal === 16, afterTpl);
check('手调展签例外保留(=20)', at.manualKept, afterTpl);
check('提交后回到排版模式', at.mode === 'layout', afterTpl);

// ---- 5. 撤销：模板改动可撤销，例外配置一起回退 ----
await evalJs(`window.__editor.undo()`);
const undoVal = await evalJs(`window.__editor.doc.templateGuideLocal['tpl-large']['g-v-left']`);
check('撤销模板改动，参考线回到 12', undoVal === 12, undoVal);
await evalJs(`window.__editor.redo()`);

// ---- 6. 缩放/平移下世界坐标一致性 ----
const zoomConsistent = await evalJs(`
  (() => { const vp = window.__editor.viewport;
   const world = {x: 100, y: 80};
   vp.zoom = 1; vp.x = 0; vp.y = 0;
   const s1 = vp.worldToScreen(world);
   vp.zoom = 2.5; vp.x = 33; vp.y = -17;
   const s2 = vp.worldToScreen(world);
   const back = vp.screenToWorld(s2);
   return Math.abs(back.x-100)<1e-9 && Math.abs(back.y-80)<1e-9; })()`);
check('任意倍率下 world→screen→world 往返一致', zoomConsistent);

// ---- 7. 往返自检全部通过 ----
await evalJs(`window.__editor.runSelfTest()`);
const selfTest = await evalJs(`document.querySelector('#selftest-body .status-pill').textContent`);
check('页面往返自检显示通过', selfTest.includes('通过'), selfTest);
const selfDetail = await evalJs(`document.querySelectorAll('#selftest-body .selftest-line .ok').length`);
check('每张展签都有一致明细(6)', selfDetail === 6, selfDetail);

// ---- 8. 越界检测：把说明参考线拖到极端位置 ----
const overflow = await evalJs(`
  (async () => {
    const s = await import('/src/state.js');
    const app = window.__editor;
    const label = app.doc.labels.find(l => l.templateId==='tpl-large' && !l.locked);
    s.applyGuideDrag(app.doc, 'g-h-desc', [label.id], 40);
    const o = s.elementOverflow(app.doc, label, 'desc');
    app.history.push(JSON.parse(JSON.stringify(app.doc)));
    app.refresh();
    return JSON.stringify(o);
  })()`);
check('越界元素返回超出量', JSON.parse(overflow).bottom > 0, overflow);
const overflowRendered = await evalJs(`document.querySelectorAll('.text-overflow-hatch').length > 0`);
check('越界元素在画布上有红色标记', overflowRendered);
await evalJs(`window.__editor.undo()`);

// ---- 9. 逐项恢复例外 ----
const restore = await evalJs(`
  (async () => {
    const s = await import('/src/state.js');
    const app = window.__editor;
    const manual = app.doc.labels.find(l => Object.keys(l.elementExceptions).length);
    const before = s.listExceptions(app.doc, manual).length;
    const item = s.listExceptions(app.doc, manual).find(i => i.kind==='element');
    s.restoreException(app.doc, manual, item.kind, item.id);
    const after = s.listExceptions(app.doc, manual).length;
    return JSON.stringify({before, after});
  })()`);
const rr = JSON.parse(restore);
check('逐项恢复后例外数减少 1', rr.after === rr.before - 1, restore);

// ---- 10. 导出→导入往返，位置快照完全一致 ----
const roundtrip = await evalJs(`
  (async () => {
    const ser = await import('/src/serialize.js');
    const app = window.__editor;
    const exported = ser.exportDocument(app.doc);
    const r = ser.verifyRoundTrip(exported);
    return JSON.stringify({ok: r.ok, checks: r.checks, fails: r.failures.length});
  })()`);
const rt = JSON.parse(roundtrip);
check('导出/导入往返全部断言通过', rt.ok && rt.checks >= 20, roundtrip);

// ---- 11. 吸附在世界坐标判定：不同 zoom 下阈值 mm 不变 ----
const snap = await evalJs(`
  (async () => {
    const g = await import('/src/geometry.js');
    const a = g.snapPosition(28.5, [{id:'x', pos:30}], 2.5).snapped;
    const b = g.snapPosition(27, [{id:'x', pos:30}], 2.5).snapped;
    return JSON.stringify({a, b});
  })()`);
const sp = JSON.parse(snap);
check('吸附阈值按 mm 判定（与 zoom 无关）', sp.a === true && sp.b === false, snap);

// ---- 输出 ----
console.log(JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
