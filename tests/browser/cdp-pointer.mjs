// 真实指针事件端到端：模拟参考线拖动，验证跟随/锁定/例外分类与撤销。
const base = await (await fetch('http://localhost:9222/json/new?http://localhost:8129/index.html', { method: 'PUT' })).json();
const ws = new WebSocket(base.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const results = [];
function check(name, cond, extra = '') { results.push({ name, ok: !!cond, extra: String(extra) }); }
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
};
await new Promise((r) => (ws.onopen = r));
function send(method, params = {}) {
  return new Promise((resolve) => { const mid = ++id; pending.set(mid, resolve); ws.send(JSON.stringify({ id: mid, method, params })); });
}
async function evalJs(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails.exception?.value || r.result.exceptionDetails.text));
  return r.result.result.value;
}
await send('Page.enable');
await new Promise((r) => setTimeout(r, 1000));

// 找到一张普通大展签的 g-v-left 命中线，取其屏幕坐标
const hit = await evalJs(`
  (() => {
    const app = window.__editor;
    const normal = app.doc.labels.find(l => l.templateId==='tpl-large' && !l.locked && Object.keys(l.guideOverrides).length===0);
    const node = document.querySelector(\`.guide-line.hit[data-guide-id='g-v-left'][data-label-id='\${normal.id}']\`);
    const r = node.getBoundingClientRect();
    return JSON.stringify({ x: Math.round(r.x + r.width/2), y: Math.round(r.y + r.height/2), labelId: normal.id });
  })()`);
const { x, y, labelId } = JSON.parse(hit);

async function mouse(type, px, py, buttons = 0) {
  await send('Input.dispatchMouseEvent', { type, x: px, y: py, buttons, button: 'left', clickCount: 1 });
}

// 拖动前：普通展签左参考线局部坐标
const before = await evalJs(`window.__editor.doc.labels.find(l=>l.id==='${labelId}').guideOverrides['g-v-left']`);
check('拖动前无 guide override', before === undefined, before);

// 按下 -> 移动 30px -> 抬起
await mouse('mousePressed', x, y, 1);
const hintDuring = await evalJs(`document.getElementById('drag-hint').classList.contains('hidden') === false`);
check('拖动中显示跟随/锁定/例外提示条', hintDuring);
const planClasses = await evalJs(`document.querySelectorAll('.guide-line.follower').length > 0 && document.querySelectorAll('.guide-line.locked-guide').length > 0`);
check('画布区分跟随(蓝)与锁定(红)参考线', planClasses);
await mouse('mouseMoved', x + 30, y, 1);
await mouse('mouseMoved', x + 30, y + 2, 1);
await mouse('mouseReleased', x + 30, y + 2, 0);
await new Promise((r) => setTimeout(r, 200));

const after = await evalJs(`window.__editor.doc.labels.find(l=>l.id==='${labelId}').guideOverrides['g-v-left']`);
check('拖动后普通展签产生 guide override', typeof after === 'number', after);

// 锁定展签没有被改
const lockedUntouched = await evalJs(`
  (() => { const l = window.__editor.doc.labels.find(x=>x.locked);
   return Object.keys(l.guideOverrides).length === 0; })()`);
check('锁定展签参考线未被批量改动', lockedUntouched);

// 撤销后 override 消失
await evalJs(`window.__editor.undo()`);
const undone = await evalJs(`window.__editor.doc.labels.find(l=>l.id==='${labelId}').guideOverrides['g-v-left']`);
check('撤销后 guide override 一并恢复', undone === undefined, undone);

// 取消拖动（Esc）：临时改动不入历史
const hit2 = JSON.parse(await evalJs(`
  (() => { const node = document.querySelector(\`.guide-line.hit[data-guide-id='g-h-title'][data-label-id='${labelId}']\`);
   const r = node.getBoundingClientRect();
   return JSON.stringify({ x: Math.round(r.x+5), y: Math.round(r.y+r.height/2) }); })()`));
await mouse('mousePressed', hit2.x, hit2.y, 1);
await mouse('mouseMoved', hit2.x, hit2.y + 25, 1);
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
const cancelled = await evalJs(`window.__editor.doc.labels.find(l=>l.id==='${labelId}').guideOverrides['g-h-title']`);
check('Esc 取消拖动，无 override 残留', cancelled === undefined, cancelled);

// 截图（缩放 150% 状态）
await evalJs(`window.__editor.viewport.setZoom(1.5, {x: 400, y: 300}); window.__editor.refresh();`);
const shot = await send('Page.captureScreenshot', { format: 'png' });
const { writeFileSync } = await import('node:fs');
const { tmpdir } = await import('node:os');
const { join } = await import('node:path');
writeFileSync(join(tmpdir(), 'label-editor-shot.png'), Buffer.from(shot.result.data, 'base64'));
check('截图已生成', !!shot.result.data);

console.log(JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
