/**
 * 浏览器交互冒烟（CDP，零依赖，仅用于本地验证，不进 npm test）。
 * 启动：node tools/browser-smoke.mjs（需先 npm run build:web 并起 dev 服务器）
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const URL = process.env.TARGET_URL ?? 'http://localhost:5173/';

const profile = await mkdtemp(join(tmpdir(), 'puppet-cdp-'));
const chrome = spawn(CHROME, [
  '--headless', '--disable-gpu', '--no-sandbox',
  `--remote-debugging-port=9222`, `--user-data-dir=${profile}`, URL,
], { stdio: ['ignore', 'pipe', 'pipe'] });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function getWsUrl() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch('http://127.0.0.1:9222/json');
      const tabs = await res.json();
      const page = tabs.find((t) => t.type === 'page' && t.url.includes('localhost'));
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch { /* 等 Chrome 起来 */ }
    await sleep(250);
  }
  throw new Error('CDP 未就绪');
}

const ws = new WebSocket(await getWsUrl());
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let msgId = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
};
const cdp = (method, params = {}) =>
  new Promise((res) => { const id = ++msgId; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });

await cdp('Runtime.enable');
await sleep(1500);

// 全新 profile 也显式清一次本地存储，保证从内置数据开始
await evalJs(`localStorage.clear()`);
await cdp('Page.enable');
await cdp('Page.reload', { ignoreCache: true });
await sleep(1800);

async function evalJs(expr) {
  const r = await cdp('Runtime.evaluate', { expression: expr, returnByValue: true });
  if (r.result.exceptionDetails) throw new Error('页面异常: ' + JSON.stringify(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text));
  return r.result.result.value;
}

const results = [];
const check = (name, cond, detail = '') => {
  results.push({ name, ok: Boolean(cond), detail });
  console.log(`${cond ? '✓' : '✖'} ${name}${detail ? ` — ${detail}` : ''}`);
};

// 1. 两张图都渲染出 6 个绳号徽章，且同号在两张图都存在
const badgeNumbers = await evalJs(`[...document.querySelectorAll('.string-badge')].map(e=>e.querySelector('text').textContent).join(',')`);
check('两张图各渲染 6 个绳号徽章', (badgeNumbers.match(/1,2,3,4,5,6/g) || []).length === 2, badgeNumbers);

// 2. 镜像关系：两个视图平移各自独立，因此比较「slot 相对视图中心」的偏移 ——
//    镜像要求相对中心的 x 偏移符号相反、绝对值接近，y 偏移接近
const mirror = await evalJs(`(() => {
  const rel = (viewSel) => {
    const svg = document.querySelector(viewSel + ' svg');
    const node = document.querySelector(viewSel + ' [data-id="slot-2"] rect');
    const ctm = svg.getScreenCTM();
    const r = node.getBoundingClientRect();
    const p = new DOMPoint(r.x + r.width / 2, r.y + r.height / 2).matrixTransform(ctm.inverse());
    return { dx: p.x - 210, dy: p.y - 230 }; // viewBox 中心 (210,230)
  };
  const back = rel('#view-back');
  const front = rel('#view-front');
  return { back, front };
})()`);
check('同一 slot id 在前台镜像出现（相对中心 x 符号相反、y 一致）',
  Math.sign(mirror.back.dx) === -Math.sign(mirror.front.dx)
  && Math.abs(Math.abs(mirror.back.dx) - Math.abs(mirror.front.dx)) < 30
  && Math.abs(mirror.back.dy - mirror.front.dy) < 40,
  JSON.stringify(mirror));

// 3. 点选后台一根绳 -> 两张图同一 id 高亮；检查器显示同一编号
await evalJs(`document.querySelector('#view-back [data-id="str-3"].string-line').dispatchEvent(new MouseEvent('click', {bubbles:true}))`);
await sleep(200);
const sel = await evalJs(`(() => ({
  backStroke: document.querySelector('#view-back [data-id="str-3"].string-line')?.getAttribute('stroke-width'),
  frontStroke: document.querySelector('#view-front [data-id="str-3"].string-line')?.getAttribute('stroke-width'),
  inspector: document.querySelector('#inspector h3')?.textContent,
}))()`);
check('点选后台 #3 后两张图同步高亮同一 id', Number(sel.backStroke) > 3 && Number(sel.frontStroke) > 3, JSON.stringify(sel));
check('检查器标题为绳 #3（编号由 id 反查）', /#3/.test(sel.inspector), sel.inspector);

// 4. 停用 #3 -> 导出检查报错并列出引用动作
await evalJs(`document.querySelector('#toggle-active').click()`);
await sleep(200);
const issue = await evalJs(`document.querySelector('#check-panel .issues li.error')?.textContent ?? ''`);
check('停用仍被动作引用的绳 -> 导出错误项', /#3/.test(issue) && /引用/.test(issue), issue.slice(0, 80));
const inactiveStyle = await evalJs(`document.querySelector('#view-back [data-id="str-3"].string-line')?.getAttribute('stroke-dasharray') ?? ''`);
check('停用绳在图上变虚线', inactiveStyle.length > 0, inactiveStyle);
// 恢复
await evalJs(`document.querySelector('#toggle-active').click()`);
await sleep(200);
const restored = await evalJs(`document.querySelector('#inspector h3')?.textContent`);
check('恢复使用后仍是 #3，无需重连', /#3/.test(restored), restored);

// 5. 换线：#2 改接右膝 -> 旧挂点出现残影提示（直接点图上的 #2 绳，避免依赖侧栏列表）
await evalJs(`document.querySelector('#view-back [data-id="str-2"].string-line').dispatchEvent(new MouseEvent('click', {bubbles:true}))`);
await sleep(150);
await evalJs(`(() => { const s=document.querySelector('#reassign-to'); s.value='a-knee-r'; document.querySelector('#do-reassign').click(); })()`);
await sleep(200);
// 只找 #2 的残影（内置数据自带一条 #5 残影，不能抓错）
const ghost = await evalJs(`[...document.querySelectorAll('#view-back .ghost-hint title')].map(e=>e.textContent).find(t=>t.includes('#2')) ?? ''`);
check('换线后旧挂点保留可读残影（#2）', /#2/.test(ghost) && /左手/.test(ghost), ghost);

// 6. 对照样例两张卡都在，且前台第 2 根落点在右半区
const ref = await evalJs(`(() => {
  const cards = document.querySelectorAll('#reference svg');
  const frontCard = cards[1];
  const txt = frontCard.textContent;
  return { count: cards.length, frontText: txt.includes('观众右手侧') };
})()`);
check('对照样例双视角卡片，前台标注第 2 根落观众右手侧', ref.count === 2 && ref.frontText, JSON.stringify(ref));

// 7. 动作面板关键帧表按绳号列头
const kfHeader = await evalJs(`[...document.querySelectorAll('.kf-table thead th')].map(e=>e.textContent).join('|')`);
check('固定时刻线长表按 #1..#6 编号列头', /#1\|#2\|#3\|#4\|#5\|#6/.test(kfHeader), kfHeader);

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
ws.close();
chrome.kill();
await sleep(300);
await rm(profile, { recursive: true, force: true });
process.exit(failed.length ? 1 : 0);
