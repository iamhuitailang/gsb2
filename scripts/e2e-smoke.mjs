/**
 * 零依赖端到端冒烟：通过 Chrome DevTools Protocol 驱动 headless Chrome，
 * 在真实 DOM 里跑一遍核心交互。Node >= 22 自带全局 WebSocket/fetch，无需安装任何包。
 *
 * 用法：先启动 vite（npm run dev），再执行 node scripts/e2e-smoke.mjs
 * 可用环境变量覆盖：APP_URL、CHROME_BIN、CDP_PORT
 */

import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const APP_URL = process.env.APP_URL ?? 'http://localhost:5199';
const CHROME_BIN =
  process.env.CHROME_BIN ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CDP_PORT = process.env.CDP_PORT ?? '9222';

const failures = [];
const consoleErrors = [];
function check(name, cond, detail = '') {
  if (cond) {
    console.log(`  ✓ ${name}`);
  } else {
    failures.push(`${name} ${detail}`);
    console.log(`  ✗ ${name} ${detail}`);
  }
}

const userData = await mkdtemp(join(tmpdir(), 'jianpu-cdp-'));
const chrome = spawn(
  CHROME_BIN,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${userData}`,
    '--no-first-run',
    APP_URL,
  ],
  { stdio: 'ignore' },
);

let ws;
let nextId = 0;
const pending = new Map();

function send(method, params = {}) {
  const id = ++nextId;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    setTimeout(() => {
      pending.delete(id);
      reject(new Error(`CDP 调用超时：${method}`));
    }, 8000);
  });
}

async function evalJs(expression) {
  const { result } = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) {
    throw new Error(`页面脚本异常：${JSON.stringify(result.exceptionDetails.exception) ?? result.exceptionDetails.text}`);
  }
  return result.value;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  // 等 CDP 就绪并拿到页面 target
  let targets = [];
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json`);
      targets = await res.json();
      if (targets.some((t) => t.type === 'page')) break;
    } catch { /* 未就绪，重试 */ }
    await sleep(250);
  }
  const page = targets.find((t) => t.type === 'page');
  if (!page) throw new Error('找不到 Chrome 页面 target');

  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      consoleErrors.push(msg.params.exceptionDetails.text);
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      consoleErrors.push(msg.params.args.map((a) => a.value ?? a.description).join(' '));
    }
  });

  await send('Runtime.enable');
  await send('Page.enable');
  // 等应用首屏渲染
  for (let i = 0; i < 40; i++) {
    const ready = await evalJs(`Boolean(document.querySelector('table.score'))`);
    if (ready) break;
    await sleep(200);
  }

  console.log('\n[1] 首屏：分区调中心与实际音高');
  const first = await evalJs(`(() => {
    const band = document.querySelector('.zone-band')?.textContent || '';
    const rows = document.querySelectorAll('table.score tbody tr').length;
    const p1 = document.querySelector('table.score tbody tr:first-child td:nth-of-type(1) .pitch')?.textContent;
    const p7 = document.querySelector('table.score tbody tr:first-child td:nth-of-type(7) .pitch')?.textContent;
    return JSON.stringify({ hasC: band.includes('1=C'), hasG: band.includes('1=G'), rows, p1, p7 });
  })()`);
  const f = JSON.parse(first);
  check('区带显示 1=C 与 1=G', f.hasC && f.hasG, JSON.stringify(f));
  check('渲染两个声部', f.rows === 2);
  check('位置1 实际音高 C4', f.p1?.startsWith('C4'), f.p1);
  check('位置7 实际音高 F#5（同名 7 的异音对照）', f.p7?.startsWith('F#5'), f.p7);

  console.log('\n[2] 音级随调走：G 区移到 A，未选区不动（延音选“断开”以观察纯平移）');
  const degreeMode = await evalJs(`(() => {
    const tie = document.querySelector('input[name=tie][value=break]');
    tie.checked = true; tie.dispatchEvent(new Event('change', { bubbles: true }));
    const mode = document.querySelector('input[name=mode][value=keep-degree]');
    mode.checked = true; mode.dispatchEvent(new Event('change', { bubbles: true }));
    const sel = document.querySelector('[data-action=pick-target]');
    sel.value = 'A'; sel.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('[data-action=apply-transpose]').click();
    const changes = document.getElementById('panel-changes').textContent;
    const p1 = document.querySelector('table.score tbody tr:first-child td:nth-of-type(1) .pitch')?.textContent;
    const p5 = document.querySelector('table.score tbody tr:first-child td:nth-of-type(5) .pitch')?.textContent;
    return JSON.stringify({ hasShift: changes.includes('半音'), p1, p5 });
  })()`);
  const d = JSON.parse(degreeMode);
  check('对照表给出半音差', d.hasShift);
  check('未选区位置1 仍是 C4', d.p1?.startsWith('C4'), d.p1);
  check('G 区位置5 由 G4 平移到 A4', d.p5?.startsWith('A4'), d.p5);

  console.log('\n[2b] 保持连贯：同样移调，延音把位置5 拉回区外的 G4');
  const connect = await evalJs(`(() => {
    document.querySelector('[data-action=reset]').click();
    const tie = document.querySelector('input[name=tie][value=connect]');
    tie.checked = true; tie.dispatchEvent(new Event('change', { bubbles: true }));
    const mode = document.querySelector('input[name=mode][value=keep-degree]');
    mode.checked = true; mode.dispatchEvent(new Event('change', { bubbles: true }));
    const sel = document.querySelector('[data-action=pick-target]');
    sel.value = 'A'; sel.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('[data-action=apply-transpose]').click();
    const p4 = document.querySelector('table.score tbody tr:first-child td:nth-of-type(4) .pitch')?.textContent;
    const p5 = document.querySelector('table.score tbody tr:first-child td:nth-of-type(5) .pitch')?.textContent;
    const report = document.getElementById('panel-changes').textContent;
    return JSON.stringify({ p4, p5, realigned: report.includes('重新对齐') });
  })()`);
  const c2 = JSON.parse(connect);
  check('位置4 区外音保持 G4', c2.p4?.startsWith('G4'), c2.p4);
  check('位置5 对齐回 G4，延音连贯', c2.p5?.startsWith('G4'), c2.p5);
  check('对照报告标注“重新对齐”', c2.realigned);

  console.log('\n[3] 保留听到的音高：移回 C，实际音高不变只改拼写');
  const pitchMode = await evalJs(`(() => {
    const mode = document.querySelector('input[name=mode][value=keep-pitch]');
    mode.checked = true; mode.dispatchEvent(new Event('change', { bubbles: true }));
    const sel = document.querySelector('[data-action=pick-target]');
    sel.value = 'C'; sel.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('[data-action=apply-transpose]').click();
    return document.getElementById('panel-changes').textContent;
  })()`);
  check('对照中出现“实际音高不变”', pitchMode.includes('实际音高不变'));

  console.log('\n[4] 切换谱二：出界音带半音差提示');
  const range = await evalJs(`(() => {
    const sel = document.querySelector('[data-action=load-score]');
    sel.value = '1'; sel.dispatchEvent(new Event('change', { bubbles: true }));
    const text = document.getElementById('panel-range').textContent;
    const outCell = document.querySelector('td.cell-out .pitch')?.textContent;
    return JSON.stringify({ hasOver: text.includes('相差 3 个半音'), outCell });
  })()`);
  const r = JSON.parse(range);
  check('报出超出 3 个半音', r.hasOver);
  check('出界单元格有高亮标记', Boolean(r.outCell?.includes('超3')), r.outCell ?? '');

  console.log('\n[5] 滑动换调边界：提示受影响的延音连接');
  const slide = await evalJs(`(() => {
    const slider = document.querySelector('[data-action=slide-boundary][data-zone="1"]');
    slider.value = '4';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    slider.dispatchEvent(new Event('change', { bubbles: true }));
    const text = document.getElementById('panel-boundary').textContent;
    const label = document.getElementById('boundary-label-1')?.textContent;
    return JSON.stringify({ mentionsTie: text.includes('连接'), label });
  })()`);
  const s = JSON.parse(slide);
  check('提示受影响连接', s.mentionsTie);
  check('边界标签更新', s.label?.includes('位置 4'), s.label);

  console.log('\n[6] 跨界延音核对按钮存在、导出按钮齐全');
  const buttons = await evalJs(`(() => JSON.stringify({
    tie: document.querySelectorAll('[data-action=play-tie]').length,
    exportText: Boolean(document.querySelector('[data-action=export-text]')),
    exportJson: Boolean(document.querySelector('[data-action=export-json]')),
  }))()`);
  const b = JSON.parse(buttons);
  check('至少两条延音可核对', b.tie >= 2, `实际 ${b.tie}`);
  check('文本/JSON 导出按钮就位', b.exportText && b.exportJson);

  console.log('\n[7] 截图留档');
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  await writeFile('/tmp/jianpu-smoke.png', Buffer.from(shot.data, 'base64'));
  check('截图已写入 /tmp/jianpu-smoke.png', true);

  check('整个过程无控制台错误', consoleErrors.length === 0, consoleErrors.join(' | '));
} catch (err) {
  failures.push(`脚本异常：${err.message}`);
  console.error(err);
} finally {
  chrome.kill();
  // Chrome 退出后文件句柄释放有延迟，临时目录清理做尽力而为的重试
  for (let i = 0; i < 3; i++) {
    try {
      await rm(userData, { recursive: true, force: true });
      break;
    } catch {
      await sleep(300);
    }
  }
}

console.log(`\n结果：${failures.length === 0 ? '全部通过' : `${failures.length} 项失败`}`);
process.exit(failures.length === 0 ? 0 : 1);
