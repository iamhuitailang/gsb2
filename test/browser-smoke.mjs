/*
 * 浏览器冒烟 / 交互验证（零依赖，Node >= 22 自带 WebSocket）
 * 用法：
 *   1) 先在仓库根目录启动静态服务：python3 -m http.server 8123
 *   2) node test/browser-smoke.mjs
 * 脚本会拉起本机 Chrome（headless），通过 CDP 真实点击页面、跑完整固定节拍演示，
 * 收集控制台异常，并把截图写到 test/smoke-shots/。
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SHOT_DIR = join(ROOT, 'test', 'smoke-shots');
mkdirSync(SHOT_DIR, { recursive: true });

const URL = process.env.CUE_URL || 'http://127.0.0.1:8123/index.html';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9333;
const DEBUG = `http://127.0.0.1:${PORT}`;

const failures = [];
function check(name, cond, extra) {
  console.log(`${cond ? '  ✓' : '  ✗'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures.push(name);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForChrome() {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`${DEBUG}/json/version`);
      if (r.ok) return true;
    } catch { /* 还没起来 */ }
    await sleep(200);
  }
  throw new Error('Chrome 远程调试端口未就绪');
}

function cdpClient(wsUrl, errors) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  const eventHandlers = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    } else if (msg.method) {
      eventHandlers.forEach((fn) => fn(msg));
    }
  });
  return new Promise((resolve, reject) => {
    ws.addEventListener('open', () => {
      const send = (method, params = {}) => new Promise((res, rej) => {
        const mid = ++id;
        pending.set(mid, { resolve: res, reject: rej });
        ws.send(JSON.stringify({ id: mid, method, params }));
      });
      resolve({
        send,
        onEvent(fn) { eventHandlers.push(fn); },
        close() { ws.close(); }
      });
    });
    ws.addEventListener('error', reject);
  });
}

async function evalJs(cdp, expression) {
  const r = await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true
  });
  if (r.exceptionDetails) {
    throw new Error('页面 JS 异常: ' + JSON.stringify(r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  }
  return r.result.value;
}

async function shot(cdp, name) {
  const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
  const file = join(SHOT_DIR, name + '.png');
  writeFileSync(file, Buffer.from(r.data, 'base64'));
  console.log(`  📸 截图 ${file}`);
}

async function main() {
  const chrome = spawn(CHROME, [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${PORT}`,
    '--remote-allow-origins=*',
    '--user-data-dir=/tmp/cue-chrome-smoke-profile',
    '--window-size=1440,960',
    URL
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  chrome.stderr.on('data', () => { /* 保留安静 */ });

  const pageErrors = [];
  const consoleErrors = [];

  try {
    await waitForChrome();
    const list = await (await fetch(`${DEBUG}/json/list`)).json();
    const target = list.find((t) => t.type === 'page' && t.url.includes('index.html')) || list.find((t) => t.type === 'page');
    if (!target) throw new Error('找不到页面 target');
    const cdp = await cdpClient(target.webSocketDebuggerUrl, pageErrors);

    cdp.onEvent((msg) => {
      if (msg.method === 'Runtime.exceptionThrown') {
        pageErrors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        consoleErrors.push(msg.params.args.map((a) => a.value || a.description || '').join(' '));
      }
    });

    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Log.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.navigate', { url: URL });
    await sleep(1200);

    // 1. 初始渲染
    const initial = await evalJs(cdp, `(() => ({
      lines: document.querySelectorAll('.cue-line').length,
      current: document.querySelector('.cue-line.is-current .cue-text')?.textContent || '',
      tabs: document.querySelectorAll('.script-tab').length,
      chips: document.querySelectorAll('.chip').length,
      title: document.getElementById('hudScriptTitle').textContent,
      hudState: document.getElementById('hudStateBadge').textContent
    }))()`);
    check('初始渲染 8 句台词', initial.lines === 8, `实际 ${initial.lines}`);
    check('首句高亮为林晚 p1', initial.current.includes('雨下了一整夜'), initial.current.slice(0, 12));
    check('两个剧本标签', initial.tabs === 2, `实际 ${initial.tabs}`);
    check('角色过滤 chips（全部+3角色）', initial.chips === 4, `实际 ${initial.chips}`);
    check('标题与暂停徽标', initial.title.includes('雨夜来信') && initial.hudState === '已暂停', `${initial.title} / ${initial.hudState}`);
    await shot(cdp, '01-initial');

    // 2. 角色过滤
    await evalJs(cdp, `document.querySelector('.chip[data-role="lin"]').click()`);
    await sleep(300);
    const filtered = await evalJs(cdp, `(() => ({
      lines: document.querySelectorAll('.cue-line').length,
      currentText: document.querySelector('.cue-line.is-current .cue-text')?.textContent || '',
      progress: document.getElementById('progressText').textContent
    }))()`);
    check('过滤林晚后只剩 4 句', filtered.lines === 4, `实际 ${filtered.lines}`);
    check('过滤后当前仍是林晚首句', filtered.currentText.includes('雨下了一整夜'));
    check('进度显示 1/4 并标注原剧本句序', /1 \/ 4/.test(filtered.progress) && /原剧本第 1 句/.test(filtered.progress), filtered.progress);
    await shot(cdp, '02-role-filter-lin');
    await evalJs(cdp, `document.querySelector('.chip[data-role="all"]').click()`);
    await sleep(200);

    // 3. 播放 + 点击句子手动接管
    await evalJs(cdp, `document.getElementById('btnPlay').click()`);
    await sleep(1300);
    const playing = await evalJs(cdp, `document.getElementById('hudStateBadge').textContent`);
    check('播放后徽标为自动播放中', playing.includes('播放'), playing);
    await evalJs(cdp, `document.querySelector('.cue-line[data-key="rain-letter::p3"]').click()`);
    await sleep(250);
    const takeover = await evalJs(cdp, `(() => ({
      current: document.querySelector('.cue-line.is-current')?.dataset.key,
      countdown: document.getElementById('countdownText').textContent,
      playLabel: document.getElementById('btnPlay').textContent
    }))()`);
    check('点击 p3 后当前句切到 p3（手动接管）', takeover.current === 'rain-letter::p3', takeover.current);
    check('播放中倒计时显示下次移动', /下次自动移动/.test(takeover.countdown), takeover.countdown);
    await evalJs(cdp, `document.getElementById('btnPlay').click()`); // 暂停
    await sleep(150);

    // 4. 区间标记：点区间模式 -> p4 -> p5
    await evalJs(cdp, `document.getElementById('btnRangeMode').click()`);
    await sleep(100);
    await evalJs(cdp, `document.querySelector('.cue-line[data-key="rain-letter::p4"]').click()`);
    await sleep(100);
    await evalJs(cdp, `document.querySelector('.cue-line[data-key="rain-letter::p5"]').click()`);
    await sleep(250);
    const range = await evalJs(cdp, `(() => ({
      skipped: document.querySelectorAll('.cue-line.is-skipped').length,
      info: document.getElementById('skipInfo').textContent,
      rangeHintHidden: document.getElementById('rangeHint').hidden,
      anchorLeft: document.querySelectorAll('.range-anchor').length
    }))()`);
    check('区间标记后 p4/p5 两行带跳过样式', range.skipped === 2, `实际 ${range.skipped}`);
    check('跳过说明列出第 4、5 句', /第 4、5 句/.test(range.info), range.info.slice(0, 60));
    check('区间模式自动退出', range.rangeHintHidden === true && range.anchorLeft === 0);
    await shot(cdp, '03-skip-range');
    await evalJs(cdp, `document.getElementById('btnClearSkip').click()`);
    await sleep(150);
    const cleared = await evalJs(cdp, `document.querySelectorAll('.cue-line.is-skipped').length`);
    check('清空跳过后样式归零', cleared === 0, `实际 ${cleared}`);

    // 5. 字号 / 间距缩放保位
    await evalJs(cdp, `(() => {
      const r = document.getElementById('fontRange'); r.value = '36';
      r.dispatchEvent(new Event('input', { bubbles: true }));
      const s = document.getElementById('spaceRange'); s.value = '2.2';
      s.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(350);
    const zoom = await evalJs(cdp, `(() => ({
      size: getComputedStyle(document.getElementById('board')).getPropertyValue('--cue-size').trim(),
      leading: getComputedStyle(document.getElementById('board')).getPropertyValue('--cue-leading').trim(),
      current: document.querySelector('.cue-line.is-current')?.dataset.key
    }))()`);
    check('字号变量变为 36px', zoom.size === '36px', zoom.size);
    check('行距变量变为 2.2', zoom.leading === '2.2', zoom.leading);
    check('缩放后当前句保持 p3', zoom.current === 'rain-letter::p3', zoom.current);
    await shot(cdp, '04-zoom-keep-current');
    await evalJs(cdp, `(() => {
      const r = document.getElementById('fontRange'); r.value = '24';
      r.dispatchEvent(new Event('input', { bubbles: true }));
      const s = document.getElementById('spaceRange'); s.value = '1.7';
      s.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await sleep(200);

    // 6. 跑完整固定节拍演示（约 18s），中途截一张区间定位后的图
    await evalJs(cdp, `document.getElementById('btnDemoStart').click()`);
    let midShot = false;
    let hud = '';
    for (let i = 0; i < 70; i++) {
      await sleep(500);
      hud = await evalJs(cdp, `document.getElementById('demoHud').textContent`);
      const logText = await evalJs(cdp, `document.getElementById('logBody').textContent`);
      if (!midShot && /区间定位/.test(logText)) {
        await shot(cdp, '05-demo-skip-resolve');
        midShot = true;
      }
      if (/节拍 20 \/ 20/.test(hud)) break;
    }
    check('演示走到第 20 拍', /节拍 20 \/ 20/.test(hud), hud.replace(/\s+/g, ' ').slice(0, 120));
    check('演示中途捕获到区间定位画面', midShot);
    await sleep(400);
    await shot(cdp, '06-demo-final');

    const demoResult = await evalJs(cdp, `(() => ({
      doneSteps: document.querySelectorAll('.scenario-step.is-done').length,
      totalSteps: document.querySelectorAll('.scenario-step').length,
      logRows: document.querySelectorAll('#logBody tr').length,
      logText: document.getElementById('logBody').textContent,
      finalCurrent: document.querySelector('.cue-line.is-current')?.dataset.key,
      hud: document.getElementById('demoHud').textContent.replace(/\\s+/g, ' ')
    }))()`);
    check('12 个演示步骤全部标记已演示', demoResult.doneSteps === demoResult.totalSteps && demoResult.totalSteps === 12,
      `${demoResult.doneSteps}/${demoResult.totalSteps}`);
    check('记录表生成了足够步骤行（>12）', demoResult.logRows > 12, `实际 ${demoResult.logRows}`);
    for (const kw of ['手动回退', '跳过区间', '顺序找到', '缩放完成', '回前台', '第20拍']) {
      check(`记录包含关键环节：${kw}`, demoResult.logText.includes(kw));
    }
    const scenarioText = await evalJs(cdp, `document.getElementById('scenarioList').textContent`);
    check('演示步骤清单含缩放节拍说明（字号 22→34）', scenarioText.includes('字号 22→34px'), scenarioText.slice(0, 80));
    check('演示结束停在第 8 句 p8', demoResult.finalCurrent === 'rain-letter::p8', demoResult.finalCurrent);

    // 7. 模拟后台 / 回前台按钮无异常
    await evalJs(cdp, `document.getElementById('btnSimHide').click()`);
    await sleep(200);
    await evalJs(cdp, `document.getElementById('btnSimShow').click()`);
    await sleep(300);
    const simOk = await evalJs(cdp, `document.getElementById('hudStateBadge').textContent`);
    check('模拟后台/回前台后徽标恢复为播放态或暂停态（无崩溃）', /播放|暂停|结尾/.test(simOk), simOk);

    await sleep(300);
    check('页面无未捕获 JS 异常', pageErrors.length === 0, pageErrors.join(' | ').slice(0, 300));
    check('控制台无 error 级别日志', consoleErrors.length === 0, consoleErrors.join(' | ').slice(0, 300));

    cdp.close();
  } finally {
    chrome.kill('SIGTERM');
    setTimeout(() => chrome.kill('SIGKILL'), 1500).unref();
  }

  console.log('\n=== 浏览器冒烟结果 ===');
  if (failures.length) {
    console.error(`失败 ${failures.length} 项：\n - ${failures.join('\n - ')}`);
    process.exit(1);
  }
  console.log('全部浏览器交互检查通过，截图见 test/smoke-shots/');
}

main().catch((err) => {
  console.error('冒烟脚本自身失败：', err);
  process.exit(2);
});
