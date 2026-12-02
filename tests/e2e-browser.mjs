/*
 * CDP 端到端测试: 用无头 Chrome 模拟用户操作并断言读数。
 *
 * 前置:
 *   1) python3 -m http.server 8765            (在仓库根目录)
 *   2) "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
 *        --headless --disable-gpu --remote-debugging-port=9222 \
 *        --user-data-dir=/tmp/chrome-cdp about:blank
 *   3) node tests/e2e-browser.mjs
 * 可用环境变量覆盖: BASE_URL(默认 http://localhost:8765/index.html)
 */
import { writeFileSync } from 'node:fs';
const BASE = process.env.BASE_URL || 'http://localhost:8765/index.html';

async function cdpConnect() {
  const list = await (await fetch('http://localhost:9222/json/list')).json();
  const target = list.find((t) => t.type === 'page');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id !== undefined && pending.has(msg.id)) { pending.get(msg.id)(msg.result); pending.delete(msg.id); }
  });
  const send = (method, params = {}) => new Promise((resolve) => {
    const mid = ++id;
    pending.set(mid, resolve);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
  return { send, ws };
}

const assert = (cond, name, detail) => {
  console.log((cond ? 'PASS' : 'FAIL'), name, detail || '');
  if (!cond) process.exitCode = 1;
};
const text = async (send, sel) => (await send('Runtime.evaluate', {
  expression: `document.querySelector(${JSON.stringify(sel)}).textContent`, returnByValue: true
})).result.value;
const click = async (send, sel) => send('Runtime.evaluate', {
  expression: `document.querySelector(${JSON.stringify(sel)}).click()`
});
const setVal = async (send, sel, v) => send('Runtime.evaluate', {
  expression: `(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.value=${v};e.dispatchEvent(new Event('change',{bubbles:true}));})()`
});
const evalJs = async (send, expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true })).result.value;

(async () => {
  const { send, ws } = await cdpConnect();
  await send('Page.enable');
  await send('Runtime.enable');
  const errors = [];
  // 自动接受 alert/confirm 对话框, 避免无头模式下阻塞
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Page.javascriptDialogOpening') {
      send('Page.handleJavaScriptDialog', { accept: true });
    }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error')
      errors.push(m.params.args.map((a) => a.value || a.description).join(' '));
  });
  const goto = async (url = BASE) => {
    await send('Page.navigate', { url });
    await new Promise((r) => setTimeout(r, 500));
    await send('Runtime.evaluate', { expression: 'window.confirm = () => true; window.alert = () => {}' });
  };
  await goto();
  await send('Runtime.evaluate', { expression: 'localStorage.clear()' });
  await goto();

  // 1. 载入样例
  await click(send, '#btn-sample');
  await new Promise((r) => setTimeout(r, 300));
  let H = await text(send, '#val-H'), s = await text(send, '#val-s');
  assert(H.startsWith('2'), '样例终点手轮读数=2', H);
  assert(s.startsWith('4'), '样例终点滑块读数=4', s);
  const rows = await evalJs(send, 'document.querySelectorAll("#log-body tr.row-head").length');
  assert(rows === 4, '样例为 3 笔动作 + 起点行', `rows=${rows}`);

  // 2. 逐格模式重走同样动作, 结果必须一致
  await click(send, '#btn-reset');
  await new Promise((r) => setTimeout(r, 250));
  await click(send, '#seg-mode button[data-mode="steps"]');
  await setVal(send, '#input-delta', 5);
  await click(send, '#btn-apply');
  await setVal(send, '#input-delta', -1);
  await click(send, '#btn-apply');
  await setVal(send, '#input-delta', -2);
  await click(send, '#btn-apply');
  H = await text(send, '#val-H'); s = await text(send, '#val-s');
  assert(H.startsWith('2') && s.startsWith('4'), '逐格输入终点与整段一致 (H=2, s=4)', `H=${H} s=${s}`);
  const stepRows = await evalJs(send, 'document.querySelectorAll("#log-body tr.row-head").length');
  assert(stepRows === 9, '逐格模式拆成 8 笔 + 起点行', `rows=${stepRows}`);
  // 逐格过程检查点: 第 6 行(反转第1格)滑块仍 5
  const sAtRow6 = await evalJs(send, `document.querySelectorAll('#log-body tr.row-head')[6].querySelectorAll('td')[7].textContent`);
  assert(sAtRow6.trim() === '5', '逐格反转第 1 格后滑块仍在 5', sAtRow6);

  // 3. 物理止挡: 直接构造到接近止挡的状态
  await send('Runtime.evaluate', { expression: 'localStorage.clear()' });
  await goto();
  await setVal(send, '#param-b', 0);
  await click(send, '#btn-apply-params');
  await setVal(send, '#param-t', 10);
  await click(send, '#btn-apply-params');
  await setVal(send, '#init-s', 8);
  await setVal(send, '#init-h', 8);
  await click(send, '#btn-apply-init');
  await setVal(send, '#input-delta', 5);
  await click(send, '#btn-apply');
  H = await text(send, '#val-H'); s = await text(send, '#val-s');
  assert(H.startsWith('13') && s.startsWith('10'), '止挡: 手轮=13(尝试5) 滑块=10(只动2)', `H=${H} s=${s}`);
  const stopTag = await evalJs(send, '!!document.querySelector(".tag.stop")');
  assert(stopTag, '止挡笔出现止挡标签');
  const stopBadge = await evalJs(send, '!!document.querySelector(".badge.stop")');
  assert(stopBadge, '出现止挡状态徽章');

  // 4. 回退到中间步再继续(分支归档)
  await send('Runtime.evaluate', { expression: 'localStorage.clear()' });
  await goto();
  await click(send, '#btn-sample');
  await new Promise((r) => setTimeout(r, 200));
  await click(send, 'tr.row-head[data-head="0"]');   // 回到第 1 步后
  await new Promise((r) => setTimeout(r, 200));
  const branchShown = await evalJs(send, 'document.querySelectorAll("#branch-area table").length');
  assert(branchShown === 1, '回退后旧走向进入分支归档', `branches=${branchShown}`);
  await setVal(send, '#input-delta', -3);
  await click(send, '#btn-apply');
  s = await text(send, '#val-s');
  // 第1步后 s=5,x=2 贴+壁; -3 => 空程2 + 移动1 => s=4
  assert(s.startsWith('4'), '回退后新走向按当前啮合侧重算 s=4', s);

  // 5. 修改中间一笔后从该笔重算
  await send('Runtime.evaluate', { expression: 'localStorage.clear()' });
  await goto();
  await click(send, '#btn-sample');
  await new Promise((r) => setTimeout(r, 200));
  await setVal(send, 'input[data-edit]', 6);   // 第1笔 +5 改 +6
  await new Promise((r) => setTimeout(r, 200));
  const logLen = await evalJs(send, 'document.querySelectorAll("#log-body tr.row-head").length');
  assert(logLen === 2, '改中间笔后该笔之后被截断(起点+1笔)', `rows=${logLen}`);
  s = await text(send, '#val-s');
  assert(s.startsWith('6'), '重算后滑块=6', s);
  const branch2 = await evalJs(send, 'document.querySelectorAll("#branch-area table").length');
  assert(branch2 >= 1, '被截断的旧线可在分支中查看');

  // 6. 零点调整: 相对位移不变
  await click(send, '#btn-zero-here');
  await new Promise((r) => setTimeout(r, 200));
  s = await text(send, '#val-s'); H = await text(send, '#val-H');
  assert(s.startsWith('0') && H.startsWith('0'), '当前读数平移为 0', `H=${H} s=${s}`);
  await setVal(send, '#input-delta', 1);
  await click(send, '#btn-apply');
  s = await text(send, '#val-s');
  assert(s.startsWith('1'), '零点平移后再走 1 格, 相对位移仍为 1', s);

  // 7. 临时试走方案 + 分叉标记
  await send('Runtime.evaluate', { expression: 'localStorage.clear()' });
  await goto();
  await click(send, '#btn-sample');
  await new Promise((r) => setTimeout(r, 200));
  await setVal(send, '#alt-b', 3);
  await setVal(send, '#alt-t', 20);
  await click(send, '#btn-alt-run');
  await new Promise((r) => setTimeout(r, 200));
  const note = await text(send, '#alt-result .diverge-note');
  assert(note.includes('第 1 笔'), '试走空程3: 标注从第 1 笔开始不同', note);
  const altS = await evalJs(send, `[...document.querySelectorAll('#alt-result .kv .v')].map(e=>e.textContent).join('|')`);
  assert(altS.includes('4 格'), '试走终点滑块=4', altS);
  const diffRows = await evalJs(send, 'document.querySelectorAll("tr.alt-diff").length');
  assert(diffRows === 3, '记录表从分叉步起 3 行加侧边标记', `rows=${diffRows}`);

  // 8. 持久化: 刷新后状态与齿隙剩余状态保留
  await goto();
  s = await text(send, '#val-s'); H = await text(send, '#val-H');
  const gapL = await text(send, '#gap-left'), gapR = await text(send, '#gap-right');
  assert(H.startsWith('2') && s.startsWith('4'), '刷新后恢复当前位置 H=2/s=4', `H=${H} s=${s}`);
  assert(gapL.trim() === '0' && gapR.trim() === '2', '刷新后恢复齿隙剩余状态 (0/2)', `${gapL}/${gapR}`);

  // 9. 截图(浅色 + 深色)
  await goto();
  await click(send, '#btn-sample');
  await new Promise((r) => setTimeout(r, 300));
  await setVal(send, '#alt-b', 3);
  await click(send, '#btn-alt-run');
  await new Promise((r) => setTimeout(r, 200));
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1500, deviceScaleFactor: 2, mobile: false });
  let shot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync('/tmp/hw-light.png', Buffer.from(shot.data, 'base64'));
  await click(send, '#btn-theme');
  await new Promise((r) => setTimeout(r, 300));
  shot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync('/tmp/hw-dark.png', Buffer.from(shot.data, 'base64'));

  assert(errors.length === 0, '浏览器控制台无 JS 错误', errors.join('; '));
  ws.close();
  console.log(process.exitCode ? '\n有失败项' : '\n端到端全部通过');
})().catch((e) => { console.error(e); process.exit(1); });
