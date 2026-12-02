/* 截图脚本: 显式产出浅色/深色/窄屏三张图, 并打印手轮旋转矩阵。
 * 前置同 e2e-browser.mjs(静态服务器 + 9222 端口的无头 Chrome)。
 * 截图输出到 /tmp/hw-{light,dark,mobile}.png */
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
    const mid = ++id; pending.set(mid, resolve);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
  return { send, ws };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const click = async (send, sel) => send('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(sel)}).click()` });
const setVal = async (send, sel, v) => send('Runtime.evaluate', {
  expression: `(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.value=${v};e.dispatchEvent(new Event('change',{bubbles:true}));})()`
});
const evalJs = async (send, expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true })).result.value;

const { send, ws } = await cdpConnect();
await send('Page.enable');
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: true });
});

async function loadSample(theme) {
  await send('Runtime.evaluate', { expression: `localStorage.setItem('handwheel-demo-theme', ${JSON.stringify(theme)})` });
  await send('Page.navigate', { url: BASE });
  await sleep(400);
  await send('Runtime.evaluate', { expression: 'window.confirm = () => true' });
  await click(send, '#btn-sample');
  await sleep(300);
  await setVal(send, '#alt-b', 3);
  await click(send, '#btn-alt-run');
  await sleep(250);
}

// 手轮角度检查: H=2 时 rotate 应为 60deg
await loadSample('light');
const transform = await evalJs(send, 'getComputedStyle(document.getElementById("wheel-rotor")).transform');
console.log('rotor transform:', transform);

await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1480, deviceScaleFactor: 2, mobile: false });
await sleep(200);
let shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
writeFileSync('/tmp/hw-light.png', Buffer.from(shot.data, 'base64'));
console.log('light shot saved');

await loadSample('dark');
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1480, deviceScaleFactor: 2, mobile: false });
await sleep(200);
shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
writeFileSync('/tmp/hw-dark.png', Buffer.from(shot.data, 'base64'));
console.log('dark shot saved');

// 窄屏(单列)
await loadSample('light');
await send('Emulation.setDeviceMetricsOverride', { width: 420, height: 1900, deviceScaleFactor: 2, mobile: true });
await sleep(300);
shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
writeFileSync('/tmp/hw-mobile.png', Buffer.from(shot.data, 'base64'));
console.log('mobile shot saved');

ws.close();
