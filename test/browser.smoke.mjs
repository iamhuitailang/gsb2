/*
 * 真实 Chrome 冒烟测试（零依赖 CDP 驱动）：
 *   node test/browser.smoke.mjs
 * 需要本机装有 Google Chrome。
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const pageUrl = pathToFileURL(join(process.cwd(), 'index.html')).href;
const profile = await mkdtemp(join(tmpdir(), 'chrome-smoke-'));

const chrome = spawn(CHROME, [
  '--headless=new', '--remote-debugging-port=9223',
  `--user-data-dir=${profile}`, '--window-size=1280,900',
  '--no-first-run', '--no-default-browser-check', 'about:blank',
], { stdio: ['ignore', 'pipe', 'ignore'] });

for (let i = 0; i < 40; i++) {
  try { await fetch('http://127.0.0.1:9223/json/version'); break; }
  catch { await new Promise((r) => setTimeout(r, 300)); }
}
const list = await (await fetch('http://127.0.0.1:9223/json')).json();
const target = list.find((t) => t.type === 'page');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));

let msgId = 0;
const pending = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
};
const cdp = (method, params = {}) => new Promise((resolve) => {
  const id = ++msgId;
  pending.set(id, (m) => resolve(m.result));
  ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => {
  const r = await cdp('Runtime.evaluate', {
    expression, returnByValue: true, awaitPromise: true,
  });
  if (r.exceptionDetails) {
    throw new Error('页面异常: ' + JSON.stringify(
      r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  }
  return r.result.value;
};

const errors = [];
await cdp('Runtime.enable');
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.method === 'Runtime.exceptionThrown') {
    errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  }
});

await cdp('Page.enable');
await cdp('Emulation.setDeviceMetricsOverride',
  { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
await cdp('Page.navigate', { url: pageUrl });
await new Promise((r) => setTimeout(r, 800));

const results = [];
const check = (name, cond) => results.push([name, !!cond]);

// 页面初始渲染
check('画板尺寸为 760×520', await evaluate(
  `(() => { const r = document.getElementById('board').getBoundingClientRect();
    return Math.round(r.width) === 760 && Math.round(r.height) === 520; })()`));
check('渲染 3 个参考点', await evaluate(
  `document.querySelectorAll('.ref-dot').length === 3`));

// ---- 合成指针事件：左键手指1捏纸、右键手指2拖参考点；坐标全部实时读取 ----
await evaluate(`
  window.__smoke = function () {
    const board = document.getElementById('board');
    const rect = board.getBoundingClientRect();
    const at = (x, y) => ({ clientX: rect.left + x, clientY: rect.top + y });
    const fire = (target, type, x, y, extra = {}) => {
      target.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerType: 'mouse',
        pointerId: 1, isPrimary: true, ...at(x, y), ...extra,
      }));
    };
    // 左纸边中点（取左 grip 的中心，避免硬编码）
    const grip = document.querySelector('.grip-left').getBoundingClientRect();
    const gx = grip.left + grip.width / 2 - rect.left;
    const gy = grip.top + grip.height / 2 - rect.top;

    // 手指1：左键捏纸并拖 20
    fire(board, 'pointerdown', gx, gy, { button: 0, buttons: 1 });
    fire(window, 'pointermove', gx + 8, gy, { button: 0, buttons: 1 });
    fire(window, 'pointermove', gx + 20, gy, { button: 0, buttons: 1 });

    // 手指2：右键在 R1 当前屏幕位置按下（纸已平移20）
    const r1 = document.querySelector('.ref-dot[data-id="R1"]').getBoundingClientRect();
    const cx = r1.left + r1.width / 2 - rect.left;
    const cy = r1.top + r1.height / 2 - rect.top;
    fire(board, 'pointerdown', cx, cy, { button: 2, buttons: 3 });
    fire(window, 'pointermove', cx + 5, cy, { button: 0, buttons: 3 });
    fire(window, 'pointermove', cx + 10, cy, { button: 0, buttons: 3 });

    const bothDown = document.querySelectorAll('.finger').length;

    // 先松捏纸手（左键），画纸回弹
    fire(window, 'pointerup', gx + 20, gy, { button: 0, buttons: 2 });
    const afterBounce = {
      paperTx: document.getElementById('paper-tx').textContent,
      delta: document.querySelector('.ref-dot[data-id="R1"] .delta').textContent,
      fingersShown: document.querySelectorAll('.finger').length,
    };
    // 再松参考点手（右键）
    fire(window, 'pointerup', cx + 10, cy, { button: 2, buttons: 0 });
    const rows = [...document.querySelectorAll('#ref-tbody tr')]
      .map((tr) => tr.innerText.replace(/\\n/g, ' '));
    return { bothDown, afterBounce, rows, logRows: document.querySelectorAll('.log-row').length };
  };
`);
const smoke = await evaluate(`window.__smoke()`);
check('双指同时在屏时显示 2 个手指标记', smoke.bothDown === 2);
check('先松捏纸手后画纸回弹到 0, 0', smoke.afterBounce.paperTx === '0, 0');
check('回弹瞬间参考点位移已是 Δ(10.0, 0.0)', smoke.afterBounce.delta.includes('10.0'));
check('松手后表格记录 R1 位移 (10.0, 0.0)', smoke.rows[0].includes('10.0'));
check('事件记录完整记录本次双手势（8 条：2 按下/4 移动/2 松开）', smoke.logRows === 8);

// ---- 内置脚本 A ----
await evaluate(`document.getElementById('btn-demo-normal').click()`);
await new Promise((r) => setTimeout(r, 2600));
const demoA = await evaluate(`({
  hidden: document.getElementById('verify-box').hidden,
  cls: document.getElementById('verify-box').className,
  text: document.getElementById('verify-text').textContent,
  rows: document.querySelectorAll('#ref-tbody tr')[0].innerText,
})`);
check('脚本A 显示验证框', demoA.hidden === false);
check('脚本A 验证通过（pass）', demoA.cls.includes('pass'));
check('脚本A 文案含实际位移 10', demoA.text.includes('10'));
check('脚本A R1 位移为 10.0', demoA.rows.includes('10.0'));

// ---- 内置脚本 B：取消恢复 0 ----
await evaluate(`document.getElementById('btn-demo-cancel').click()`);
await new Promise((r) => setTimeout(r, 2600));
const demoB = await evaluate(`({
  cls: document.getElementById('verify-box').className,
  text: document.getElementById('verify-text').textContent,
  rows: document.querySelectorAll('#ref-tbody tr')[0].innerText,
})`);
check('脚本B 验证通过', demoB.cls.includes('pass'));
check('脚本B 位移恢复为 0', demoB.rows.includes('(0.0, 0.0)') && demoB.text.includes('0'));

// ---- 脚本 C：交叉身份 ----
await evaluate(`document.getElementById('btn-demo-cross').click()`);
await new Promise((r) => setTimeout(r, 2600));
const demoC = await evaluate(`document.getElementById('verify-text').textContent`);
check('脚本C 交叉身份不互换', demoC.includes('身份未互换'));

// ---- 录制/回放 ----
const replay = await evaluate(`
  (async () => {
    document.getElementById('btn-reset').click();
    const board = document.getElementById('board');
    const rect = board.getBoundingClientRect();
    const fire = (target, type, x, y, extra = {}) => target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerType: 'mouse', pointerId: 1,
      isPrimary: true, clientX: rect.left + x, clientY: rect.top + y, ...extra,
    }));
    const grip = document.querySelector('.grip-left').getBoundingClientRect();
    const gx = grip.left + grip.width / 2 - rect.left;
    const gy = grip.top + grip.height / 2 - rect.top;
    fire(board, 'pointerdown', gx, gy, { button: 0, buttons: 1 });
    fire(window, 'pointermove', gx + 30, gy, { button: 0, buttons: 1 });
    fire(window, 'pointerup', gx + 30, gy, { button: 0, buttons: 0 });
    await new Promise((r) => setTimeout(r, 50));
    const canReplay = !document.getElementById('btn-replay').disabled;
    const before = document.getElementById('paper-tx').textContent;
    document.getElementById('btn-replay').click();
    await new Promise((r) => setTimeout(r, 900));
    return { canReplay, before, after: document.getElementById('paper-tx').textContent };
  })()
`);
check('手动操作后可回放录制事件', replay.canReplay);
check('回放后状态与录制一致（平移 30, 0）',
  replay.before === '30, 0' && replay.after === '30, 0');

check('页面无未捕获 JS 异常', errors.length === 0);

let fail = 0;
for (const [name, ok] of results) {
  console.log(`${ok ? '✓' : '✗'} ${name}`);
  if (!ok) fail++;
}
if (errors.length) console.error('JS 异常:', errors);
console.log(`\n${results.length - fail}/${results.length} 通过`);

ws.close();
chrome.kill();
try { await rm(profile, { recursive: true, force: true, maxRetries: 3 }); } catch (_) {}
process.exit(fail ? 1 : 0);
