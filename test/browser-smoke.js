/* 浏览器端到端冒烟（开发用）：CDP 驱动本机 Chrome 验证页面交互与持久化并截图。
 * 前置：在仓库根目录启动静态服务：python3 -m http.server 8931
 * 运行：node test/browser-smoke.js
 */
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const path = require('path');

const PORT = 9223;
const WEB_PORT = 8931;
const REPO_ROOT = path.resolve(__dirname, '..');
const URL = process.env.RAIL_URL || 'http://127.0.0.1:' + WEB_PORT + '/index.html';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const USER_DIR = '/tmp/chrome-rail-cdp';
fs.rmSync(USER_DIR, { recursive: true, force: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 自带静态服务器（这样只需 `node test/browser-smoke.js` 一条命令）
const server = spawn('python3', ['-m', 'http.server', String(WEB_PORT), '--bind', '127.0.0.1'], {
  cwd: REPO_ROOT, stdio: ['ignore', 'ignore', 'pipe']
});
server.stderr.on('data', () => {});
function waitForHttp(port, pathname, tries = 40) {
  return new Promise((resolve, reject) => {
    let n = 0;
    const tick = () => {
      const req = http.request({ host: '127.0.0.1', port, path: pathname, method: 'GET' }, (res) => {
        res.resume(); resolve();
      });
      req.on('error', () => { if (++n > tries) reject(new Error('静态服务器未就绪')); else setTimeout(tick, 250); });
      req.end();
    };
    tick();
  });
}

function getJson(path, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path, method }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => { try { resolve(JSON.parse(data)); } catch (e) { reject(new Error('bad json')); } });
    });
    req.on('error', reject);
    req.end();
  });
}

const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--remote-debugging-port=' + PORT, '--remote-allow-origins=*', '--user-data-dir=' + USER_DIR,
  '--window-size=1440,1000', 'about:blank'
], { stdio: ['ignore', 'pipe', 'pipe'] });
chrome.stderr.on('data', () => {});

const failures = [];
const pageErrors = [];
function check(name, cond, extra) {
  console.log((cond ? '  PASS ' : '  FAIL ') + name + (extra ? '  :: ' + extra : ''));
  if (!cond) failures.push(name + (extra ? ' :: ' + extra : ''));
}

let ws = null;
(async () => {
  try {
    await waitForHttp(WEB_PORT, '/index.html');
    let version = null;
    for (let i = 0; i < 40; i++) {
      try { version = await getJson('/json/version'); break; } catch (e) { await sleep(250); }
    }
    if (!version) throw new Error('Chrome DevTools 未就绪');

    let tab;
    try { tab = await getJson('/json/new?' + encodeURIComponent(URL), 'PUT'); }
    catch (e) { tab = await getJson('/json/new?' + encodeURIComponent(URL), 'GET'); }
    ws = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }); });

    let msgId = 0;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
      if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params.exceptionDetails;
        pageErrors.push((d.exception && d.exception.description) || d.text);
      }
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
        pageErrors.push('console.error: ' + m.params.args.map((a) => a.value || a.description || '').join(' '));
      }
    });
    function send(method, params = {}) {
      const id = ++msgId;
      return new Promise((resolve) => { pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
    }
    await send('Runtime.enable');
    await send('Page.enable');
    await sleep(1800);

    async function evalJs(expr) {
      const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.result && r.result.exceptionDetails) {
        throw new Error('页面异常: ' + JSON.stringify(r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description || r.result.exceptionDetails.text));
      }
      return r.result.result.value;
    }
    async function shot(name) {
      const r = await send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync('/tmp/rail-smoke-' + name + '.png', Buffer.from(r.result.data, 'base64'));
      console.log('  shot -> /tmp/rail-smoke-' + name + '.png');
    }

    console.log('\n[1] 初始加载与自检');
    const init = await evalJs(`(() => ({
      hasEngine: !!window.TrackEngine,
      rows: document.querySelectorAll('.tl-row').length,
      round: document.querySelector('#roundNum').textContent,
      selfTest: document.querySelector('#selfTestResult .st-summary').textContent.trim(),
      markers: document.querySelectorAll('#layer-occ .occ-marker').length,
      boardPaths: document.querySelectorAll('#layer-track path').length,
      scenarios: document.querySelectorAll('.scenario-btn').length
    }))()`);
    check('引擎全局可用', init.hasEngine);
    check('默认 1 个时间线轮(R0)', init.rows === 1, 'rows=' + init.rows);
    check('初始轮号 0', init.round === '0');
    check('自检全部通过', init.selfTest.includes('全部通过'), init.selfTest.slice(0, 60));
    check('棋盘静态轨径已绘制(>=8)', init.boardPaths >= 8, 'paths=' + init.boardPaths);
    check('默认场景画出 4 个占用记号(A2+B2)', init.markers === 4, 'markers=' + init.markers);
    check('3 个场景按钮', init.scenarios === 3);
    await shot('01-default-r0');

    console.log('\n[2] 要求3：推进一次 -> A 优先进 W，B 等待');
    await evalJs(`document.querySelector('#btnStep').click()`);
    await sleep(200);
    const afterStep = await evalJs(`(() => ({
      round: document.querySelector('#roundNum').textContent,
      msg: document.querySelector('#messageBar').textContent,
      rows: document.querySelectorAll('.tl-row').length,
      r1report: document.querySelector('.tl-row[data-goto="1"] .tl-report').textContent,
      ls: JSON.parse(localStorage.getItem('toy-railway-sim-v1')).frames[1].trains
    }))()`);
    check('轮号到 1', afterStep.round === '1');
    check('消息条说明 A(1号车) 优先/B 等待', /1号车.*优先/.test(afterStep.msg) && /等待/.test(afterStep.msg), afterStep.msg.slice(0, 80));
    check('时间线 2 行', afterStep.rows === 2);
    check('R1 报告含竞争等待', afterStep.r1report.includes('竞争等待'));
    check('R1 A 位置 M1·W', afterStep.ls.A.cells.join(',') === 'M1,W', JSON.stringify(afterStep.ls.A.cells));
    check('R1 B 位置不变 N2·N1', afterStep.ls.B.cells.join(',') === 'N2,N1', JSON.stringify(afterStep.ls.B.cells));
    await shot('02-conflict-r1');

    console.log('\n[3] 要求5：尾巴锁道岔完整操作序列');
    await evalJs(`document.querySelector('[data-scenario="tailLock"]').click()`);
    await sleep(200);
    const lock0 = await evalJs(`(() => ({
      round: document.querySelector('#roundNum').textContent,
      guide: document.querySelector('#guidePanel .guide-title').textContent,
      pendingB: document.querySelector('.seg[data-train="B"] button.active').textContent
    }))()`);
    check('载入尾巴场景并停在 R0', lock0.round === '0' && lock0.guide.includes('尾巴锁道岔'), lock0.guide);
    check('B 的下一轮指令默认为停留', lock0.pendingB === '原地停', lock0.pendingB);
    await evalJs(`document.querySelector('#btnStep').click()`);
    await evalJs(`document.querySelector('#btnStep').click()`);
    await sleep(200);
    const atR2 = await evalJs(`(() => ({
      round: document.querySelector('#roundNum').textContent,
      A: JSON.parse(localStorage.getItem('toy-railway-sim-v1')).frames[2].trains.A.cells.join(','),
      guideDone: document.querySelectorAll('#guidePanel .guide-step.done').length
    }))()`);
    check('两次推进后 R2，A=M1,M2', atR2.round === '2' && atR2.A === 'M1,M2', atR2.A);
    check('引导第 1 步打勾', atR2.guideDone >= 1, 'done=' + atR2.guideDone);

    await evalJs(`document.querySelector('#switchPanel [data-toggle="S1"]').click()`);
    await sleep(200);
    const blocked = await evalJs(`(() => ({
      msg: document.querySelector('#messageBar').textContent,
      cls: document.querySelector('#messageBar').className,
      busyChips: Array.from(document.querySelectorAll('.switch-card')[0].querySelectorAll('.prot-chip.busy')).map(e=>e.textContent),
      hot: document.querySelectorAll('#layer-hot .hot-halo').length,
      ring: document.querySelectorAll('#layer-switch .lock-ring').length,
      swS1: JSON.parse(localStorage.getItem('toy-railway-sim-v1')).frames[2].sw.S1
    }))()`);
    check('被挡消息指明 M1 与 A 车尾', blocked.msg.includes('M1') && blocked.msg.includes('车尾') && blocked.msg.includes('S1'), blocked.msg.slice(0, 120));
    check('消息条为 error 样式', blocked.cls.includes('error'));
    check('S1 卡片 M1 保护 chip 标忙', blocked.busyChips.some((t) => t.includes('M1') && t.includes('A')), JSON.stringify(blocked.busyChips));
    check('图上出现红色高亮区段', blocked.hot >= 1, 'hot=' + blocked.hot);
    check('图上 S1 有锁定脉冲环', blocked.ring >= 1, 'ring=' + blocked.ring);
    check('被挡后 S1 状态仍 main', blocked.swS1 === 'main');
    await shot('03-taillock-blocked');

    await evalJs(`document.querySelector('#btnStep').click()`);
    await sleep(200);
    const atR3 = await evalJs(`(() => ({
      round: document.querySelector('#roundNum').textContent,
      A: JSON.parse(localStorage.getItem('toy-railway-sim-v1')).frames[3].trains.A.cells.join(',')
    }))()`);
    check('第三次推进后 R3，A=M2,E（尾巴离开 M1）', atR3.round === '3' && atR3.A === 'M2,E', atR3.A);

    await evalJs(`document.querySelector('#switchPanel [data-toggle="S1"]').click()`);
    await sleep(200);
    const switched = await evalJs(`(() => ({
      msg: document.querySelector('#messageBar').textContent,
      cls: document.querySelector('#messageBar').className,
      pill: document.querySelectorAll('.switch-card')[0].querySelector('.route-pill').textContent,
      swS1: JSON.parse(localStorage.getItem('toy-railway-sim-v1')).frames[3].sw.S1,
      guideDone: document.querySelectorAll('#guidePanel .guide-step.done').length
    }))()`);
    check('同样操作这次成功', switched.cls.includes('success') && switched.msg.includes('已扳到'), switched.msg.slice(0, 100));
    check('S1 卡片路由徽章显示支线', switched.pill === '会车支线', switched.pill);
    check('R3 存档 S1=siding', switched.swS1 === 'siding');
    check('引导 4 步全部打勾', switched.guideDone === 4, 'done=' + switched.guideDone);
    await shot('04-taillock-switched');

    console.log('\n[4] 要求4：交会时间线 + 中间轮改写重算');
    await evalJs(`document.querySelector('[data-scenario="meet"]').click()`);
    await sleep(200);
    const meet = await evalJs(`(() => ({
      round: document.querySelector('#roundNum').textContent,
      rows: document.querySelectorAll('.tl-row').length,
      r3A: JSON.parse(localStorage.getItem('toy-railway-sim-v1')).frames[3].trains.A.cells.join(','),
      r3B: JSON.parse(localStorage.getItem('toy-railway-sim-v1')).frames[3].trains.B.cells.join(','),
      swSeq: JSON.parse(localStorage.getItem('toy-railway-sim-v1')).frames.map(f=>(f.sw.S1==='main'?'正':'支')+(f.sw.S2==='main'?'正':'支')).join(''),
      logEntries: document.querySelectorAll('#activityLog .log-entry').length
    }))()`);
    check('交会场景直接定位 R3 会车定格', meet.round === '3', 'round=' + meet.round);
    check('时间线 10 轮', meet.rows === 10, 'rows=' + meet.rows);
    check('R3 A=Y2,Y1（支线）', meet.r3A === 'Y2,Y1', meet.r3A);
    check('R3 B=M1,M2（正线）', meet.r3B === 'M1,M2', meet.r3B);
    check('道岔状态序列含多种组合', /正支/.test(meet.swSeq) && /正正/.test(meet.swSeq) && /支正/.test(meet.swSeq), meet.swSeq);
    check('脚本操作记录已载入', meet.logEntries >= 10, 'logs=' + meet.logEntries);
    await shot('05-meet-r3');

    const editResult = await evalJs(`(() => {
      const before = JSON.parse(localStorage.getItem('toy-railway-sim-v1')).frames.map(f=>f.sw.S1+f.sw.S2).join('|');
      const sel = document.querySelector('select[data-round="3"][data-train="A"]');
      sel.value = 'back';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      const d = JSON.parse(localStorage.getItem('toy-railway-sim-v1'));
      const after = d.frames.map(f=>f.sw.S1+f.sw.S2).join('|');
      return {
        cursor: document.querySelector('#roundNum').textContent,
        selVal: document.querySelector('select[data-round="3"][data-train="A"]').value,
        swKept: before === after,
        r3A: d.frames[3].trains.A.cells.join(','),
        r4A: d.frames[4].trains.A.cells.join(','),
        guideDone: document.querySelectorAll('#guidePanel .guide-step.done').length
      };
    })()`);
    check('改写后光标跳到 R3', editResult.cursor === '3');
    check('下拉值为 back', editResult.selVal === 'back');
    check('重算后各轮道岔状态序列不变', editResult.swKept);
    check('R3 按倒退重算 A=N2,E', editResult.r3A === 'N2,E', editResult.r3A);
    check('R4 已连锁重算 A=N1,N2', editResult.r4A === 'N1,N2', editResult.r4A);
    check('引导第 2 步打勾', editResult.guideDone >= 2, 'done=' + editResult.guideDone);
    await shot('06-meet-edited');

    console.log('\n[5] 重新打开（刷新）保留时间线与每轮道岔');
    await send('Page.navigate', { url: URL });
    await sleep(2200);
    const reopened = await evalJs(`(() => ({
      rows: document.querySelectorAll('.tl-row').length,
      round: document.querySelector('#roundNum').textContent,
      storedFrames: JSON.parse(localStorage.getItem('toy-railway-sim-v1')).frames.length,
      r3ActionA: JSON.parse(localStorage.getItem('toy-railway-sim-v1')).frames[3].action.A,
      r3sw: (()=>{const f=JSON.parse(localStorage.getItem('toy-railway-sim-v1')).frames[3];return f.sw.S1+'/'+f.sw.S2;})(),
      saveState: document.querySelector('#saveState').textContent
    }))()`);
    check('刷新后时间线行数恢复为 10', reopened.rows === 10, 'rows=' + reopened.rows);
    check('刷新后停在最新轮 R9', reopened.round === '9', 'round=' + reopened.round);
    check('localStorage 10 帧', reopened.storedFrames === 10);
    check('R3 改写的 back 指令保留', reopened.r3ActionA === 'back');
    check('R3 道岔状态保留为 正线/支线', reopened.r3sw === 'main/siding', reopened.r3sw);
    check('保存状态指示已恢复/自动保存', /已自动保存|已从本地恢复/.test(reopened.saveState), reopened.saveState);
    await shot('07-reopened');

    console.log('\n[6] 控制台错误检查');
    await sleep(500);
    const realErrors = pageErrors.filter((e) => !/Failed to load resource|favicon|GPU|gpu|Fontconfig|dbus|DevTools|ContextResult|swiftshader|GL |Vulkan/i.test(e));
    check('页面无未捕获异常/console.error', realErrors.length === 0, realErrors.slice(0, 3).join(' || '));
  } catch (e) {
    failures.push('冒烟脚本异常: ' + e.message);
    console.error('SMOKE ERROR', e);
  } finally {
    try { if (ws) ws.close(); } catch (e) {}
    chrome.kill();
    try { server.kill(); } catch (e) {}
    await sleep(300);
    console.log('\n================ 浏览器冒烟结果 ================');
    if (failures.length) { console.log('失败 ' + failures.length + ' 项:'); failures.forEach((f) => console.log(' - ' + f)); process.exit(1); }
    console.log('全部浏览器冒烟检查通过');
    process.exit(0);
  }
})();
