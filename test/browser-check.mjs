/* 无头浏览器端到端走查（零依赖，Node 内置 WebSocket + CDP + 本机 Chrome）
 * 用法：node test/browser-check.mjs
 * 会驱动真实页面走完题目第 5 条剧本 + 多解/建议/导出/错配演示，并截图到 /tmp/46855-shots。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9333 + Math.floor(Math.random() * 200);
const PROFILE = `/tmp/46855-chrome-profile-${PORT}`;
const SHOT_DIR = '/tmp/46855-shots';
fs.mkdirSync(SHOT_DIR, { recursive: true });
fs.rmSync(PROFILE, { recursive: true, force: true });

const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-sandbox',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${PROFILE}`,
  '--no-first-run', '--no-default-browser-check', '--disable-extensions',
  '--window-size=1440,1100',
  'file://' + path.join(ROOT, 'index.html'),
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function getJson(url) { const r = await fetch(url); return r.json(); }

let ws;
try {
  for (let i = 0; i < 80; i++) {
    try { await getJson(`http://127.0.0.1:${PORT}/json/version`); break; } catch { await sleep(250); }
  }
  const list = await getJson(`http://127.0.0.1:${PORT}/json/list`);
  const page = list.find((t) => t.type === 'page' && t.url.includes('index.html')) || list.find((t) => t.type === 'page');
  if (!page) throw new Error('未找到 Chrome 页面目标');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', () => rej(new Error('WS 连接失败')), { once: true }); });

  let mid = 0;
  const pending = new Map();
  const pageErrors = [];
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id);
      m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
    }
    if (m.method === 'Runtime.exceptionThrown') {
      pageErrors.push(m.params.exceptionDetails?.exception?.description || JSON.stringify(m.params.exceptionDetails));
    }
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      pageErrors.push('console.error: ' + m.params.args.map((a) => a.value || a.description || '').join(' '));
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++mid; pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Log.enable');
  await sleep(600);

  async function evalPage(expression) {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('页面脚本异常: ' + (r.exceptionDetails.exception?.description || JSON.stringify(r.exceptionDetails)));
    return r.result.value;
  }
  async function shot(name) {
    const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    fs.writeFileSync(path.join(SHOT_DIR, `${name}.png`), Buffer.from(r.data, 'base64'));
    console.log(`  📸 截图 ${name}.png`);
  }

  // 页面内驱动脚本：真实 DOM 点击 + 断言
  const driver = `(async () => {
    const checks = [];
    const ok = (name, cond, detail='') => checks.push({ name, ok: !!cond, detail: String(detail).slice(0, 300) });
    const $ = (s, r=document) => r.querySelector(s);
    const $$ = (s, r=document) => [...r.querySelectorAll(s)];
    const txt = (s) => ($(s) ? $(s).innerText : '');
    const click = (s) => { const el = $(s); if (!el) throw new Error('找不到元素: ' + s); el.click(); return el; };
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));

    ok('引擎已加载', !!window.RackEngine);
    ok('初始渲染 3 张零件卡', $$('.part-card').length === 3, $$('.part-card').length);
    ok('SVG 渲染 3 个空位组', $$('#rack-svg [data-bay]').length >= 3, $$('#rack-svg [data-bay]').length);
    ok('默认选中甲', $('.part-card[aria-pressed="true"]')?.textContent.includes('甲'));
    ok('初始诊断为甲→1号且可装入', /装入\\s*1号空位/.test($('[data-act="install"]')?.textContent || ''), $('[data-act="install"]')?.textContent);

    // —— 剧本 1：甲 → 2号（翻面）触发堵乙提示 ——
    click('.cand-chip[data-bay="b2"][data-ori="flipped"]');
    await sleep(50);
    const blockTxt = $('#panel').innerText;
    ok('甲→2 出现堵路红框', !!$('.consequence.block'));
    ok('提示点名乙', blockTxt.includes('乙') && /无处可装|堵住|堵死/.test(blockTxt), blockTxt.match(/[\\s\\S]{0,40}乙[\\s\\S]{0,80}/)?.[0]);
    ok('提示指明 2 号被甲占用', blockTxt.includes('2号') && blockTxt.includes('甲'));
    ok('给出改试 1 号按钮', !!$('.consequence.block [data-act="pick-candidate"][data-bay="b1"]'));
    ok('诊断卡显示两口全对（局部可卡）', /两口全对 · 可卡入/.test($('.diag .verdict-badge')?.textContent || ''));

    // —— 剧本 2：甲 → 1号可完成，依次装齐 ——
    click('.cand-chip[data-bay="b1"][data-ori="normal"]');
    await sleep(50);
    ok('甲→1 绿色全局链路', !!$('.consequence.ok') && /可以完成整套/.test($('.consequence.ok').innerText));
    ok('链路含 甲→1号 / 乙→2号 / 丙→3号',
      $('.consequence.ok').innerText.includes('甲') && $('.consequence.ok').innerText.includes('乙') && $('.consequence.ok').innerText.includes('丙'));
    click('[data-act="install"]'); // 装甲1，自动选乙
    await sleep(50);
    ok('装甲后自动选中乙', $('.part-card[aria-pressed="true"]')?.textContent.includes('乙'));
    ok('乙的默认目标是 2 号且可装', /装入\\s*2号空位/.test($('[data-act="install"]')?.textContent || ''), $('[data-act="install"]')?.textContent);
    click('[data-act="install"]'); // 装乙2，自动选丙
    await sleep(50);
    ok('装乙后自动选中丙', $('.part-card[aria-pressed="true"]')?.textContent.includes('丙'));
    click('[data-act="install"]'); // 装丙3
    await sleep(50);
    ok('整套完成条出现', !!$('.global-status.done') && /整套摆法完成/.test($('.global-status.done').innerText));
    ok('进度 3/3', /已装\\s*3\\/3/.test($('.progress-txt').textContent));
    ok('装配清单三行均已填', $$('.board-row.is-filled').length === 3, $$('.board-row.is-filled').length);
    ok('SVG 出现三片零件', $$('#rack-svg .part-group').length >= 3);

    // 导出内容（页面内直接调引擎 + 点按钮不报错）
    const md = window.RackEngine.buildMarkdownReport(window.RackEngine.CLASSIC, {
      b1: { partId:'A', orientation:'normal', pinned:false },
      b2: { partId:'B', orientation:'normal', pinned:false },
      b3: { partId:'C', orientation:'normal', pinned:false },
    });
    ok('导出报告含逐口配对表', md.includes('第一口 · 左槽') && md.includes('第二口 · 右槽') && md.includes('复核报告'));
    let exportClickOk = true; let exportErr = '';
    try { click('#export-md-btn'); click('#export-json-btn'); } catch (e) { exportClickOk = false; exportErr = e.message; }
    ok('导出按钮点击无异常', exportClickOk, exportErr);
    await sleep(300);

    // —— 剧本 3：清空 → 甲装2 → 钉住 → 手工限制归因 ——
    click('#reset-btn'); await sleep(80);
    ok('重置后进度 0/3', /已装\\s*0\\/3/.test($('.progress-txt').textContent));
    click('.cand-chip[data-bay="b2"][data-ori="flipped"]'); await sleep(50);
    ok('堵路时装入按钮文案为仍装入', /仍装入\\s*2号空位/.test($('[data-act="install"]')?.textContent || ''), $('[data-act="install"]')?.textContent);
    click('[data-act="install"]'); await sleep(50); // 甲@2（未钉）
    ok('甲已在 2 号清单行', !!$('.board-row[data-bay-row="b2"].is-filled'));
    click('.board-row[data-bay-row="b2"] [data-act="toggle-pin"]'); await sleep(80); // 钉住
    const dl = $('.deadlock-box');
    ok('钉甲@2 后出现死锁归因框', !!dl);
    ok('归因点名乙无位', dl && dl.innerText.includes('乙') && dl.innerText.includes('无处可装'));
    ok('明确指出哪条手工限制', dl && /挡住结果的手工限制[\\s\\S]*甲[\\s\\S]*2号/.test(dl.innerText), dl?.innerText.slice(0,400));
    ok('存在取消该钉的按钮', !!$('.deadlock-actions [data-act="toggle-pin"][data-bay="b2"]'));
    ok('清单行显示已钉样式', !!$('.board-row[data-bay-row="b2"].is-pinned'));
    // SVG 冲突描边 + 标签
    ok('SVG 2号区有冲突闪烁层', !!$('#rack-svg [data-bay="b2"] .conflict-pulse'));
    click('.deadlock-actions [data-act="toggle-pin"][data-bay="b2"]'); await sleep(80); // 取消钉
    ok('取消钉后死锁框消失', !$('.deadlock-box'));
    ok('取消钉后出现可行摆法按钮', !!$('[data-act="suggest"]'));

    // —— 建议预览 / 取消还原（经典场景唯一解，当前板是 甲@2 未钉）——
    click('[data-act="suggest"]'); await sleep(80);
    ok('预览浮动条出现', $('#action-bar').classList.contains('show') && !!$('.bar-card.preview'));
    ok('预览为唯一解 甲1乙2丙3', $('.bar-card.preview').innerText.includes('1号=甲') && $('.bar-card.preview').innerText.includes('2号=乙'));
    click('[data-act="cancel-preview"]'); await sleep(80);
    ok('取消后浮动条收起', !$('#action-bar').classList.contains('show'));
    ok('取消后当前摆法仍是甲@2（未被预览改动）', !!$('.board-row[data-bay-row="b2"].is-filled') && !$('.board-row[data-bay-row="b1"].is-filled'));

    // —— 错配演示：甲→3 第一口接住、间距 -12mm ——
    click('.demo-btn[data-bay="b3"][data-ori="normal"]'); await sleep(80);
    ok('错配诊断为不可装', !!$('.diag.verdict-bad'));
    const diagTxt = $('#diagnostic-card').innerText;
    ok('诊断含 12mm 间距差', diagTxt.includes('12mm'));
    ok('诊断说明第一口已接住', diagTxt.includes('第一处已接住') || diagTxt.includes('第一口'));
    ok('SVG 画出 Δ -12mm 标注', $('#rack-svg').innerHTML.includes('间距 Δ -12mm'));
    ok('SVG 有红色状态环', !!$('#rack-svg [data-bay="b3"] .status-ring[stroke="#dc2626"]'));

    // —— 切换双解场景：两种摆法切换 + 采纳 + 撤销 ——
    const sel = $('#scenario-select'); sel.value = 'swap'; sel.dispatchEvent(new Event('change')); await sleep(100);
    ok('双解场景 4 张零件卡', $$('.part-card').length === 4);
    ok('双解场景 4 个空位组', $$('#rack-svg [data-bay]').length >= 4);
    click('[data-act="suggest"]'); await sleep(80);
    ok('双解预览显示 1/2', $('.bar-card.preview').innerText.includes('第 1/2 种'), $('.bar-card.preview')?.innerText.slice(0,120));
    click('.bar-card [data-act="cycle-preview"][data-dir="1"]'); await sleep(80);
    ok('换一个到 2/2', $('.bar-card.preview').innerText.includes('第 2/2 种'));
    const desc2 = $('.bar-card.preview').innerText;
    ok('第二方案是丁戊互换', /1号=(丁|戊)[\\s\\S]*2号=(丁|戊)/.test(desc2));
    await window.__shot?.(2);
    click('.bar-card [data-act="adopt-preview"]'); await sleep(100);
    ok('采纳后出现撤销条', !!$('.bar-card.undo') && $('#action-bar').classList.contains('show'));
    ok('采纳后四行装满', $$('.board-row.is-filled').length === 4);
    click('[data-act="undo-adopt"]'); await sleep(80);
    ok('撤销后回到采纳前（空板 0/4）', /已装\\s*0\\/4/.test($('.progress-txt').textContent), $('.progress-txt')?.textContent);

    // —— 钉住丁@1 后建议不得挪动它 ——
    click('[data-act="select-part"][data-id="D"]'); await sleep(50);
    click('[data-act="install"]'); await sleep(80); // 丁 → m1
    ok('丁装入 1 号', !!$('.board-row[data-bay-row="m1"].is-filled'));
    click('.board-row[data-bay-row="m1"] [data-act="toggle-pin"]'); await sleep(80);
    click('[data-act="suggest"]'); await sleep(80);
    ok('钉丁@1 后预览只有 1/1', $('.bar-card.preview')?.innerText.includes('第 1/1 种'), $('.bar-card.preview')?.innerText.slice(0,160));
    ok('预览方案中 1号=丁', $('.bar-card.preview').innerText.includes('1号=丁'));
    click('.bar-card [data-act="adopt-preview"]'); await sleep(80);
    ok('采纳后丁仍在 1 号且保持钉住', !!$('.board-row[data-bay-row="m1"].is-pinned') && $('.board-row[data-bay-row="m1"] [data-act="toggle-pin"]').getAttribute('aria-pressed') === 'true');
    ok('其余三片自动补齐', $$('.board-row.is-filled').length === 4);
    ok('进度显示 📌1', $('.progress-txt').innerText.includes('📌1'));

    return { checks, finalText: document.body.innerText.slice(0, 200) };
  })()`;

  // 在页面里挂一个截图钩子不方便（CDP 截图在 Node 侧），改为驱动分阶段截图：
  // 先执行驱动的前半段不可行（整段一次执行），因此这里改为：执行完整驱动，
  // 截图由下面的关键路径单独再跑一轮可视化脚本。
  const result = await evalPage(driver);
  const failed = result.checks.filter((c) => !c.ok);
  console.log(`\n浏览器走查：${result.checks.length - failed.length}/${result.checks.length} 项通过`);
  result.checks.forEach((c) => console.log(`  ${c.ok ? '✓' : '✗'} ${c.name}${c.ok ? '' : '  >>> ' + c.detail}`));
  if (pageErrors.length) {
    console.log('\n页面错误/异常：');
    pageErrors.forEach((e) => console.log('  ! ' + e.slice(0, 500)));
  }

  // 画布直接点击路径（不经过右侧候选 chip）：点 SVG 2 号空位应自动切到翻面并给出堵路提示
  const canvasPath = await evalPage(`(async () => {
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const sel = document.querySelector('#scenario-select');
    sel.value = 'classic'; sel.dispatchEvent(new Event('change')); await sleep(80);
    document.querySelector('#reset-btn').click(); await sleep(80);
    document.querySelector('#rack-svg [data-bay="b2"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await sleep(80);
    return {
      block: !!document.querySelector('.consequence.block'),
      hasYi: document.querySelector('#panel').innerText.includes('乙'),
      trialPill: document.querySelector('#rack-svg .trial-pop text')?.textContent || '',
    };
  })()`);
  console.log(`画布点击路径: ${JSON.stringify(canvasPath)}`);
  if (!canvasPath.block || !canvasPath.hasYi) { console.error('✗ 画布直接点击路径失败'); process.exit(1); }
  console.log('  ✓ 画布点 2 号空位 → 自动翻面核对并提示堵乙');

  // 第二轮：复位到关键画面截图（经典堵路 + 钉死锁 + 错配 + 双解）
  await evalPage(`(async () => {
    const $ = (s) => document.querySelector(s);
    const click = (s) => $(s).click();
    const sleep = (ms) => new Promise(r=>setTimeout(r,ms));
    const sel = $('#scenario-select'); sel.value='classic'; sel.dispatchEvent(new Event('change')); await sleep(100);
    click('#reset-btn'); await sleep(100);
    click('.cand-chip[data-bay="b2"][data-ori="flipped"]'); await sleep(100);
  })()`);
  await shot('01-classic-A2-blocking');

  await evalPage(`(async () => {
    const $ = (s) => document.querySelector(s);
    const click = (s) => $(s).click();
    const sleep = (ms) => new Promise(r=>setTimeout(r,ms));
    click('[data-act="install"]'); await sleep(60);
    click('.board-row[data-bay-row="b2"] [data-act="toggle-pin"]'); await sleep(120);
  })()`);
  await shot('02-classic-pin-A2-deadlock');

  await evalPage(`(async () => {
    const $ = (s) => document.querySelector(s);
    const click = (s) => $(s).click();
    const sleep = (ms) => new Promise(r=>setTimeout(r,ms));
    click('.deadlock-actions [data-act="toggle-pin"][data-bay="b2"]'); await sleep(60);
    click('.demo-btn[data-bay="b3"][data-ori="normal"]'); await sleep(120);
  })()`);
  await shot('03-classic-mismatch-A3-spacing');

  await evalPage(`(async () => {
    const $ = (s) => document.querySelector(s);
    const click = (s) => $(s).click();
    const sleep = (ms) => new Promise(r=>setTimeout(r,ms));
    const sel = $('#scenario-select'); sel.value='swap'; sel.dispatchEvent(new Event('change')); await sleep(120);
    click('[data-act="suggest"]'); await sleep(100);
    click('.bar-card [data-act="cycle-preview"][data-dir="1"]'); await sleep(120);
  })()`);
  await shot('04-swap-second-solution-preview');

  // 移动端窄屏截图
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(300);
  await evalPage(`(async () => {
    const sleep = (ms) => new Promise(r=>setTimeout(r,ms));
    const sel = document.querySelector('#scenario-select');
    sel.value = 'classic'; sel.dispatchEvent(new Event('change')); await sleep(150);
    document.querySelector('.demo-btn[data-bay="b3"][data-ori="normal"]').click(); await sleep(150);
    window.scrollTo(0, 0);
  })()`);
  await shot('05-mobile-mismatch');
  await send('Emulation.clearDeviceMetricsOverride');

  ws.close();
  chrome.kill();
  await sleep(800);
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch { /* Chrome 尚未释放文件，忽略临时目录 */ }
  if (failed.length || pageErrors.length) { console.error('\n浏览器走查存在失败项'); process.exit(1); }
  console.log('\n浏览器端到端走查全部通过 ✅ 截图位于 /tmp/46855-shots');
  process.exit(0);
} catch (err) {
  console.error('浏览器走查脚本自身失败:', err);
  chrome.kill();
  process.exit(2);
}
