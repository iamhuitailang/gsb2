/* 无头 Chrome 交互冒烟测试（零依赖，通过 --remote-debugging + CDP 驱动） */
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'podium-chrome-'));
const url = 'file://' + path.resolve('index.html');

const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--remote-debugging-port=9222', '--user-data-dir=' + profile, url,
], { stdio: ['ignore', 'pipe', 'pipe'] });

function getJson(u) {
  return new Promise((resolve, reject) => {
    http.get(u, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve(JSON.parse(d)));
    }).on('error', reject);
  });
}

let ws;
const wsHandlers = { message: [] };
function wsSend(raw) { ws.send(raw); }
function cdp(method, params = {}) {
  const id = Math.floor(Math.random() * 1e9);
  wsSend(JSON.stringify({ id, method, params }));
  return new Promise((resolve) => {
    const handler = (data) => {
      const msg = JSON.parse(typeof data === 'string' ? data : data.toString());
      if (msg.id === id) {
        wsHandlers.message = wsHandlers.message.filter((f) => f !== handler);
        resolve(msg.result);
      }
    };
    wsHandlers.message.push(handler);
  });
}

const results = [];
function check(label, cond, extra) {
  results.push({ label, ok: !!cond, extra: extra || '' });
  console.log((cond ? '✓' : '✗') + ' ' + label + (extra ? ' — ' + extra : ''));
}

async function evalJs(expr) {
  const r = await cdp('Runtime.evaluate', { expression: expr, returnByValue: true });
  if (r.exceptionDetails) throw new Error('JS 异常: ' + JSON.stringify(r.exceptionDetails.exception));
  return r.result.value;
}

async function click(selector) {
  // 每次点击都重新查询：dispatch 后 #app 会整块重建，旧节点已脱离文档
  const ok = await evalJs(`(function(){
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    el.click();
    return true;
  })()`);
  if (!ok) throw new Error('找不到可点击元素: ' + selector);
  await sleep(80);
}

async function main() {
  for (let i = 0; i < 40; i++) {
    try { await getJson('http://127.0.0.1:9222/json/version'); break; } catch { await sleep(250); }
  }
  const pages = await getJson('http://127.0.0.1:9222/json');
  const page = pages.find((p) => p.url.startsWith('file://'));

  // Node 24 内置全局 WebSocket（addEventListener 风格，这里适配成统一分发）
  ws = new globalThis.WebSocket(page.webSocketDebuggerUrl);
  ws.addEventListener('message', (ev) => {
    wsHandlers.message.forEach((f) => f(ev.data));
  });
  if (ws.readyState !== 1) {
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
  }
  const errors = [];
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Runtime.exceptionThrown') {
      errors.push(JSON.stringify(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
    }
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      errors.push(m.params.args.map((a) => a.value || a.description).join(' '));
    }
  });
  await cdp('Runtime.enable');

  await sleep(300);

  // 0. 清空本 profile 可能残留的存档，保证测试隔离
  await evalJs(`localStorage.clear()`);
  await cdp('Page.enable');
  await cdp('Page.reload', { ignoreCache: true });
  await sleep(400);

  // 1. 进入主持人视图
  await click('[data-view="host"]');
  await sleep(150);
  check('主持人视图渲染出发言台', await evalJs(`!!document.querySelector('.stage')`));
  check('固定样例面板存在', await evalJs(`document.querySelectorAll('.step-item').length === 29`));

  // 2. 代三人举手 -> 下一位
  await click('[data-raise="p2"]');
  await click('[data-raise="p3"]');
  await click('[data-raise="p4"]');
  const q1 = await evalJs(`[...document.querySelectorAll('.queue-item .q-name')].map(e=>e.textContent).join(',')`);
  check('三人举手后队列正确', q1 === '周舟,陈默,赵启', q1);
  await click('[data-act="next"]');
  const speaker = await evalJs(`document.querySelector('.stage-slot.speaking .slot-name').textContent`);
  check('下一位后周舟发言', speaker === '周舟', speaker);

  // 3. 重复举手被拦截（按钮已禁用，直接走状态机验证 toast 逻辑）
  const blocked = await evalJs(`(function(){
    const before = PodiumStore.getState().seq;
    UI.dispatch(PodiumReducer.actions.raise('p3'));
    const st = PodiumStore.getState();
    return st.seq === before + 1 && st.log.at(-1).kind === 'blocked';
  })()`);
  check('重复举手被拦截并留痕', blocked);

  // 4. 插话保位
  await evalJs(`UI.dispatch(PodiumReducer.actions.interrupt('p6'))`);
  const stage = await evalJs(`({
    speaking: document.querySelector('.stage-slot.speaking .slot-name').textContent,
    paused: document.querySelector('.stage-slot.paused .slot-name').textContent,
    interrupt: document.querySelector('.stage-slot.interrupt .slot-name').textContent
  })`);
  check('插话三格：发言/保留/插话', stage.speaking === '周舟' && stage.paused === '周舟' && stage.interrupt === '何越', JSON.stringify(stage));
  await click('[data-act="end-interrupt"]');
  const after = await evalJs(`document.querySelector('.stage-slot.speaking .slot-name').textContent`);
  check('结束插话回到周舟', after === '周舟', after);

  // 5. 暂停 + 重排预览/应用
  await evalJs(`UI.dispatch(PodiumReducer.actions.setPaused(true))`);
  await evalJs(`UI.dispatch(PodiumReducer.actions.raise('p5'))`);
  await click('[data-act="reorder-open"]');
  const previewBanner = await evalJs(`!!document.querySelector('.preview-banner')`);
  check('重排预览打开且实际顺序不变提示存在', previewBanner);
  // 草稿把第 1 位后移两次到队尾（当前队列 p3,p4,p5）
  await click('[data-reorder-move="0|1"]');
  await click('[data-reorder-move="1|2"]');
  const draft = await evalJs(`[...document.querySelectorAll('.queue-item.draft .q-name')].map(e=>e.textContent).join(',')`);
  check('草稿重排为 赵启,许知夏,陈默', draft === '赵启,许知夏,陈默', draft);
  await click('[data-act="reorder-apply"]');
  const realQ = await evalJs(`[...document.querySelectorAll('.queue-item .q-name')].map(e=>e.textContent).join(',')`);
  check('应用后实际顺序更新', realQ === '赵启,许知夏,陈默', realQ);

  // 6. 切到参与者视图：同一份实际顺序
  await click('[data-view="participant"]');
  await sleep(150);
  const partQ = await evalJs(`[...document.querySelectorAll('.queue-item .q-name')].map(e=>e.textContent).join(',')`);
  check('参与者视图看到相同实际顺序', partQ === '赵启,许知夏,陈默', partQ);

  // 7. 参与者自己举手 + 旧视图迟到撤销
  async function choosePerson(pid) {
    await evalJs(`(function(){
      const sel = document.querySelector('#person-select');
      sel.value = ${JSON.stringify(pid)};
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await sleep(80);
  }
  await choosePerson('p3');
  await click('[data-my="raise"]'); // p3 已在队列中（由主持代举），应提示已拦截
  const stillThere = await evalJs(`PodiumStore.getState().queue.filter(id=>id==='p3').length`);
  check('参与者重复举手不会产生两次', stillThere === 1);

  // 用 p7 演示完整的旧代号流程
  await choosePerson('p7');
  const selectedOk = await evalJs(`document.querySelector('#person-select').value === 'p7'`);
  check('身份已切换为 p7', selectedOk);
  await click('[data-my="raise"]');
  await click('[data-stale="capture"]');
  const hand1 = await evalJs(`PodiumStore.getState().hands.p7.handId`);
  await click('[data-my="lower"]');
  await click('[data-my="raise"]');
  const hand2 = await evalJs(`PodiumStore.getState().hands.p7.handId`);
  check('重新举手后代号变化', hand1 !== hand2);
  await click('[data-stale="lower"]'); // 旧代号迟到撤销
  const stillRaised = await evalJs(`!!PodiumStore.getState().hands.p7 && PodiumStore.getState().queue.includes('p7')`);
  check('旧代号迟到撤销被拦截，新举手保持有效', stillRaised);

  // 8. 变动记录弹窗
  await click('[data-open-log=""]');
  const logRows = await evalJs(`document.querySelectorAll('#log-tbody tr').length`);
  const stateSeq = await evalJs(`PodiumStore.getState().log.length`);
  check('变动记录弹窗列出全部事件', logRows === stateSeq, `${logRows}/${stateSeq}`);
  await evalJs(`document.querySelector('[data-close-modal]').click()`);

  // 9. 刷新后从存档恢复
  await cdp('Page.enable');
  await cdp('Page.reload', { ignoreCache: true });
  await sleep(400);
  const restored = await evalJs(`({
    view: PodiumStore.loadPref().view,
    queue: PodiumStore.getState().queue.slice(),
    hand7: !!PodiumStore.getState().hands.p7,
    logCount: PodiumStore.getState().log.length
  })`);
  check('重载后恢复原进度（视图、队列、举手、记录）', restored.hand7 && restored.logCount === stateSeq && restored.queue.includes('p7'), JSON.stringify(restored));

  check('全程无控制台错误', errors.length === 0, errors.join(' | '));

  ws.close();
  chrome.kill();
  await sleep(500);
  try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch { /* 系统临时目录会自动清理 */ }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  process.exit(failed.length ? 1 : 0);
}

main().catch(async (e) => {
  chrome.kill();
  await sleep(300);
  try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch { /* ignore */ }
  console.error(e);
  process.exit(1);
});
