#!/usr/bin/env node
// 浏览器冒烟测试：启动内置静态服务器 + 本机 Chrome（CDP），
// 真实加载 index.html，点击「题5验收」、撤回、手动加水/关孔/取水，断言读数与控制台无错误。
// 用法：node test/browser-smoke.mjs
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT_CDP = 9347;
const PROFILE = '/tmp/tank-cdp-profile-46854';

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json' };

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const srv = createServer(async (req, res) => {
      try {
        let urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
        if (urlPath === '/') urlPath = '/index.html';
        const file = path.join(ROOT, urlPath);
        if (!file.startsWith(ROOT)) { res.writeHead(403); res.end('forbidden'); return; }
        const data = await readFile(file);
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
        res.end(data);
      } catch (e) {
        res.writeHead(404); res.end('not found');
      }
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
    srv.on('error', reject);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cdpConnect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  let id = 0;
  const pending = new Map();
  const events = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    } else if (msg.method) {
      events.push(msg);
    }
  });
  function send(method, params = {}) {
    const myId = ++id;
    return new Promise((resolve, reject) => {
      pending.set(myId, { resolve, reject });
      ws.send(JSON.stringify({ id: myId, method, params }));
    });
  }
  return { ws, send, events, close: () => ws.close() };
}

async function getJson(url, method = 'GET') {
  const r = await fetch(url, { method });
  return r.json();
}

async function main() {
  const failures = [];
  const assert = (cond, msg) => {
    console.log((cond ? '  ✅ ' : '  ❌ ') + msg);
    if (!cond) failures.push(msg);
  };

  const srv = await startStaticServer();
  const port = srv.address().port;
  const pageUrl = `http://127.0.0.1:${port}/index.html`;
  console.log(`静态服务器: ${pageUrl}`);

  const chrome = spawn(CHROME, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    `--remote-debugging-port=${PORT_CDP}`, '--remote-allow-origins=*',
    `--user-data-dir=${PROFILE}`, 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let chromeErr = '';
  chrome.stderr.on('data', (d) => { chromeErr += d.toString(); });

  let cdp = null;
  try {
    // 等待 CDP 端点
    let version = null;
    for (let i = 0; i < 40; i++) {
      try { version = await getJson(`http://127.0.0.1:${PORT_CDP}/json/version`); break; }
      catch { await sleep(250); }
    }
    if (!version) throw new Error('Chrome CDP 未启动。' + chromeErr.slice(-500));

    // 新建标签页（新版 Chrome 要求 PUT）
    let tab;
    try { tab = await getJson(`http://127.0.0.1:${PORT_CDP}/json/new?${encodeURIComponent(pageUrl)}`, 'PUT'); }
    catch { tab = await getJson(`http://127.0.0.1:${PORT_CDP}/json/new?${encodeURIComponent(pageUrl)}`); }
    if (!tab.webSocketDebuggerUrl) throw new Error('无法创建 CDP 标签页: ' + JSON.stringify(tab).slice(0, 300));

    cdp = await cdpConnect(tab.webSocketDebuggerUrl);
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Log.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });

    // 导航到测试页
    await cdp.send('Page.navigate', { url: pageUrl });
    for (let i = 0; i < 40; i++) {
      const r = await cdp.send('Runtime.evaluate', { expression: '!!window.__tankApp', returnByValue: true });
      if (r.result.value) break;
      await sleep(200);
    }
    await sleep(600);

    const evalJs = async (expr) => {
      const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error('JS 异常: ' + JSON.stringify(r.exceptionDetails.exception?.description || r.exceptionDetails.text));
      return r.result.value;
    };

    console.log('— 页面加载与自检 —');
    const selfPassed = await evalJs('window.TankSolver.selfCheck().passed');
    assert(selfPassed === true, '页面内 TankSolver.selfCheck() 全部通过');
    const svgCount = await evalJs('document.querySelectorAll("#tank-stage svg").length');
    assert(svgCount === 1, 'SVG 剖面图已渲染');
    const roomCards = await evalJs('document.querySelectorAll(".room-card").length');
    assert(roomCards === 3, '默认教具渲染 3 张读数卡（实际 ' + roomCards + '）');

    console.log('— 点击「运行题 5 验收」—');
    await evalJs("document.getElementById('btn-acceptance').click()");
    await sleep(300);
    const finalVol = await evalJs('window.__tankApp.state.vol.map(x=>Math.round(x*1000)/1000)');
    assert(Math.abs(finalVol[0] - 2) < 1e-6 && Math.abs(finalVol[1] - 6) < 1e-6,
      `验收脚本最终体积为 [2, 6]（实际 ${JSON.stringify(finalVol)}）`);
    const finalLevels = await evalJs('window.__tankApp.state.vol.map((v,i)=>v/window.__tankApp.state.cfg.chambers[i].w)');
    assert(Math.abs(finalLevels[0] - 2) < 1e-6 && Math.abs(finalLevels[1] - 3) < 1e-6,
      `最终水面为 [2, 3] 格（实际 ${JSON.stringify(finalLevels.map(x=>Math.round(x*100)/100))}）`);
    const banner = await evalJs("document.querySelector('.acceptance-banner')?.textContent || ''");
    assert(banner.includes('全部通过'), '验收面板显示全部通过：' + banner.trim().slice(0, 40));
    const checkItems = await evalJs("document.querySelectorAll('#acceptance-result .check-item.ok').length");
    const checkTotal = await evalJs("document.querySelectorAll('#acceptance-result .check-item').length");
    assert(checkItems === checkTotal && checkTotal >= 6, `验收断言全部 ✓（${checkItems}/${checkTotal}）`);
    assert(await evalJs('window.__tankApp.pastCount') === 3, '验收三步各产生一条历史（past=3）');

    console.log('— 撤回三笔 —');
    await evalJs('window.__tankApp.undo()');
    let v = await evalJs('window.__tankApp.state.vol');
    assert(Math.abs(v[0] - 3) < 1e-6 && Math.abs(v[1] - 6) < 1e-6, '撤回第③笔（取水）后回到 [3,6]');
    await evalJs('window.__tankApp.undo()');
    v = await evalJs('window.__tankApp.state.vol');
    assert(Math.abs(v[0] - 3) < 1e-6 && Math.abs(v[1] - 6) < 1e-6, '撤回第②笔（关孔）后回到 [3,6]');
    const kindAfterUndo2 = await evalJs('window.__tankApp.state.cfg.edges[0].kind');
    assert(kindAfterUndo2 === 'hole', '撤回关孔那笔后底孔恢复为 hole（实际 ' + kindAfterUndo2 + '）');
    await evalJs('window.__tankApp.undo()');
    v = await evalJs('window.__tankApp.state.vol');
    assert(Math.abs(v[0]) < 1e-9 && Math.abs(v[1]) < 1e-9, '撤回第①笔（加水）后回到 [0,0]');
    assert(await evalJs('window.__tankApp.pastCount') === 0, '历史栈清空');

    console.log('— 真实控件路径：输入 9 → 加水 → 关底孔 → 取 1 —');
    await evalJs(`(() => { const a=document.getElementById('amount-input'); a.value='9';
      document.getElementById('btn-add').click(); })()`);
    v = await evalJs('window.__tankApp.state.vol');
    assert(Math.abs(v[0] - 3) < 1e-6 && Math.abs(v[1] - 6) < 1e-6, `控件加水 9 后 [3,6]（实际 ${JSON.stringify(v.map(x=>Math.round(x*100)/100))}）`);
    await evalJs("window.__tankApp.applyEdgeKind(0,'wall')");
    v = await evalJs('window.__tankApp.state.vol');
    assert(Math.abs(v[0] - 3) < 1e-6 && Math.abs(v[1] - 6) < 1e-6, '关闭底孔瞬间水量保留 [3,6]');
    await evalJs(`(() => { const a=document.getElementById('amount-input'); a.value='1';
      document.getElementById('btn-remove').click(); })()`);
    v = await evalJs('window.__tankApp.state.vol');
    const lv = await evalJs('window.__tankApp.state.vol.map((x,i)=>x/window.__tankApp.state.cfg.chambers[i].w)');
    assert(Math.abs(v[0] - 2) < 1e-6 && Math.abs(v[1] - 6) < 1e-6, `控件取水后体积 [2,6]（实际 ${JSON.stringify(v)}）`);
    assert(Math.abs(lv[0] - 2) < 1e-6 && Math.abs(lv[1] - 3) < 1e-6, `控件路径水面 [2,3]（实际 ${JSON.stringify(lv.map(x=>Math.round(x*100)/100))}）`);
    const flowRows = await evalJs("document.querySelectorAll('.flow-row').length");
    assert(flowRows === 0, '关孔后取水这一笔无跨口转移行（实际 ' + flowRows + '）');
    // 重新打开底孔应出现宽→窄转移行
    await evalJs("window.__tankApp.applyEdgeKind(0,'hole')");
    const flowAfterReopen = await evalJs("document.querySelectorAll('.flow-row').length");
    const reopenText = await evalJs("document.querySelector('.flow-row')?.textContent || ''");
    assert(flowAfterReopen === 1 && reopenText.includes('2室 → 1室'), '重开底孔出现 2室→1室 转移行：' + reopenText.replace(/\\s+/g, ' ').trim().slice(0, 60));

    console.log('— 控制台错误检查 —');
    const isFaviconNoise = (m) => /favicon\.ico/.test(JSON.stringify(m.params || {}));
    const consoleErrors = cdp.events.filter((m) => {
      if (m.method === 'Runtime.exceptionThrown') return true;
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') return true;
      if (m.method === 'Log.entryAdded' && m.params.entry?.level === 'error') {
        return !isFaviconNoise(m);
      }
      return false;
    });
    assert(consoleErrors.length === 0, '浏览器控制台无异常/错误（' + consoleErrors.length + ' 条）');
    if (consoleErrors.length) {
      console.log(JSON.stringify(consoleErrors.slice(0, 3), null, 2).slice(0, 1500));
    }

    console.log('— 390px 窄屏横向溢出检查 —');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 1600, deviceScaleFactor: 1, mobile: true });
    await sleep(400);
    const metrics = await evalJs(`(() => {
      const svg = document.querySelector('#tank-stage svg');
      const r = svg.getBoundingClientRect();
      return { scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth,
        svgWidth: Math.round(r.width), svgRight: Math.round(r.right), stageClient: document.getElementById('tank-stage').clientWidth };
    })()`);
    console.log('  acceptance 状态 metrics: ' + JSON.stringify(metrics));
    assert(metrics.scrollWidth <= metrics.innerWidth + 2,
      `390px 下（题5两室）无横向溢出（scrollWidth=${metrics.scrollWidth}, innerWidth=${metrics.innerWidth}）`);

    // 再以 390 指标真实重载三室 #demo 预设（查询参数不同 → 整页加载，哈希钩子会执行 runDemo）
    await cdp.send('Page.navigate', { url: pageUrl + '?mobile=1#demo' });
    for (let i = 0; i < 40; i++) {
      const ok = await evalJs('!!window.__tankApp && document.querySelectorAll(".room-card").length === 3 && !!document.querySelector(".flow-row")');
      if (ok) break;
      await sleep(200);
    }
    await evalJs('window.scrollTo(0,0)');
    await sleep(500);
    const demoMetrics = await evalJs(`(() => {
      const svg = document.querySelector('#tank-stage svg');
      const r = svg.getBoundingClientRect();
      return { scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth,
        svgWidth: Math.round(r.width), svgRight: Math.round(r.right) };
    })()`);
    console.log('  demo 三室 metrics: ' + JSON.stringify(demoMetrics));
    assert(demoMetrics.scrollWidth <= demoMetrics.innerWidth + 2,
      `390px 下（演示三室）无横向溢出（scrollWidth=${demoMetrics.scrollWidth}）`);
    assert(demoMetrics.svgRight <= demoMetrics.innerWidth + 2,
      `390px 下 SVG 右缘不超出视口（svgRight=${demoMetrics.svgRight}, inner=${demoMetrics.innerWidth}）`);
    const mshot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const { writeFile } = await import('node:fs/promises');
    await writeFile('/tmp/tank-shots/cdp-mobile-demo.png', Buffer.from(mshot.data, 'base64'));
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await sleep(200);

    // 截一张最终状态图留档
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    await writeFile('/tmp/tank-shots/cdp-final.png', Buffer.from(shot.data, 'base64'));
    console.log('  📷 截图已保存 /tmp/tank-shots/cdp-final.png 与 cdp-mobile-demo.png');
  } catch (e) {
    failures.push('冒烟脚本执行异常: ' + e.message);
    console.error(e);
  } finally {
    try { cdp?.close(); } catch {}
    chrome.kill();
    srv.close();
  }

  console.log('\\n' + (failures.length ? `冒烟失败 ${failures.length} 项` : '浏览器冒烟全部通过'));
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
