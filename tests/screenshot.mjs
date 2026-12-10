// 真实渲染截图:加载 120 张样片,在初始位置和滚动中段各截一张
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:4174';

const profile = await mkdtemp(join(tmpdir(), 'bag-shot-'));
const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  '--window-size=390,680', 'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] });
const debugPort = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('timeout')), 10000);
  chrome.stderr.on('data', chunk => {
    const m = String(chunk).match(/DevTools listening on ws:\/\/[\d.]+:(\d+)\//);
    if (m) { clearTimeout(timer); resolve(Number(m[1])); }
  });
});
const target = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()
  .then(list => list.find(t => t.type === 'page').webSocketDebuggerUrl);
const ws = new WebSocket(target);
await once(ws, 'open');
let id = 0;
const pending = new Map();
ws.addEventListener('message', event => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
  }
});
const send = (method, params = {}) => {
  const mid = ++id;
  ws.send(JSON.stringify({ id: mid, method, params }));
  return new Promise((resolve, reject) => pending.set(mid, { resolve, reject }));
};
const evalJs = async expression => (await send('Runtime.evaluate', {
  expression, returnByValue: true, awaitPromise: true,
})).result?.value;

await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', {
  width: 390, height: 680, deviceScaleFactor: 2, mobile: true,
});
await send('Page.navigate', { url: BASE });
await new Promise(r => setTimeout(r, 600));

await evalJs(`(async () => {
  const dt = new DataTransfer();
  for (let i = 0; i < 120; i += 1) {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="75" height="45">' +
      '<rect width="75" height="45" fill="hsl(' + (i * 3 % 360) + ',55%,42%)"/>' +
      '<text x="6" y="28" fill="#fff" font-size="16">' + i + '</text></svg>';
    dt.items.add(new File([svg], '北棚-' + String(i + 1).padStart(3, '0') + '.svg',
      { type: 'image/svg+xml' }));
  }
  const input = document.querySelector('#files');
  input.files = dt.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await new Promise(r => setTimeout(r, 100));
})()`);

async function shot(path, scrollTop) {
  await evalJs(`(async () => {
    const s = document.querySelector('#attachments');
    s.scrollTop = ${scrollTop};
    await new Promise(r => setTimeout(r, 150));
  })()`);
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  await writeFile(path, Buffer.from(data, 'base64'));
  console.log('wrote', path, 'live=', await evalJs('__bag.liveUrlCount()'));
}
await shot('/tmp/bag-top.png', 0);
await shot('/tmp/bag-middle.png', 3200);
await shot('/tmp/bag-bottom.png', 7680 - 430);

ws.close();
chrome.kill();
await once(chrome, 'exit');
await rm(profile, { recursive: true, force: true });
