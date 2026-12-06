#!/usr/bin/env node
/**
 * 边批小样铺 —— 零依赖浏览器交互冒烟（Chrome DevTools Protocol）。
 * 运行：node test/browser-check.cjs
 * 需要本机有 Chrome（可用 CHROME_BIN 指定路径）。
 * 覆盖：加载无异常、拖选加批、要求 5 点击序列与页末断言、缩纸钉冲突与释放、自检报告。
 * 截图写入 /tmp/marg-*.png。
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const REPO = path.resolve(__dirname, '..');
const URL = 'file://' + path.join(REPO, 'index.html');
const PORT = 9333;
const CHROME = process.env.CHROME_BIN || [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  'google-chrome',
].find((p) => fs.existsSync(p)) || 'google-chrome';
const PROFILE = path.join(os.tmpdir(), 'marg-cdp-profile-' + process.pid);

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  :: ' + detail : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForHttp(url, tries = 40) {
  for (let i = 0; i < tries; i += 1) {
    try { const r = await fetch(url); if (r.ok) return await r.json(); } catch { /* retry */ }
    await sleep(250);
  }
  throw new Error('DevTools endpoint not ready: ' + url);
}

function connectWs(wsUrl, onEvent) {
  const ws = new WebSocket(wsUrl);
  let nextId = 1;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    } else if (msg.method) {
      onEvent(msg);
    }
  });
  return new Promise((resolve, reject) => {
    ws.addEventListener('open', () => resolve({
      send(method, params = {}) {
        const id = nextId += 1;
        return new Promise((res, rej) => {
          pending.set(id, { resolve: res, reject: rej });
          ws.send(JSON.stringify({ id, method, params }));
        });
      },
      close: () => ws.close(),
    }));
    ws.addEventListener('error', reject);
  });
}

async function main() {
  fs.rmSync(PROFILE, { recursive: true, force: true });
  fs.mkdirSync(PROFILE, { recursive: true });
  const chrome = spawn(CHROME, [
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${PROFILE}`,
    '--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
    '--window-size=1680,1080',
    URL,
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  let chromeErr = '';
  chrome.stderr.on('data', (d) => { chromeErr += d.toString(); });

  const pageErrors = [];
  let cdp;
  try {
    await waitForHttp(`http://127.0.0.1:${PORT}/json/version`);
    const list = await waitForHttp(`http://127.0.0.1:${PORT}/json/list`);
    const target = list.find((t) => t.type === 'page' && t.url.includes('index.html')) || list.find((t) => t.type === 'page');
    if (!target) throw new Error('no page target');
    cdp = await connectWs(target.webSocketDebuggerUrl, (msg) => {
      if (msg.method === 'Runtime.exceptionThrown') {
        pageErrors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        pageErrors.push('console.error: ' + msg.params.args.map((a) => a.value || a.description || '').join(' '));
      }
    });
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');

    const evalJs = async (expression) => {
      const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) {
        throw new Error('page exception: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
      }
      return r.result.value;
    };
    const shot = async (file) => {
      const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
      console.log('  screenshot ->', file);
    };

    // 等待应用启动
    for (let i = 0; i < 40; i += 1) {
      const ready = await evalJs('!!(window.Marginalia && document.querySelector("#noteList .note-item"))');
      if (ready) break;
      await sleep(250);
    }
    await sleep(400);

    // 1. 初始状态
    const init = await evalJs(`(() => ({
      notes: document.querySelectorAll('#noteList .note-item').length,
      cards: document.querySelectorAll('.note-card[data-card-id]:not(.ghost-preview)').length,
      dots: document.querySelectorAll('.anchor-dot').length,
      checksPass: document.querySelectorAll('#checkReport .check-card.pass').length,
      checksTotal: document.querySelectorAll('#checkReport .check-card').length,
      req5ok: !!document.querySelector('#checkReport .check-card[data-check="req5"].pass'),
      summary: (window.__none || '')
    }))()`);
    check('初始页渲染 3 条旁注 / 3 张纸边卡 / 6 个跨列角标', init.notes === 3 && init.cards === 3 && init.dots === 6, JSON.stringify(init));
    check('自检 6 项全部通过（含要求5）', init.checksPass === 6 && init.checksTotal === 6 && init.req5ok, `${init.checksPass}/${init.checksTotal}`);
    await shot('/tmp/marg-cdp-1-initial.png');

    // 2. 拖选正文一段（i=20 → i=24）并加批
    const rects = await evalJs(`(() => {
      const out = {};
      for (const i of [20, 24]) {
        const el = document.querySelector('.cell[data-i="'+i+'"]');
        const r = el.getBoundingClientRect();
        out[i] = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      }
      return out;
    })()`);
    await evalJs(`(() => {
      const a = ${JSON.stringify(rects[20])};
      const b = ${JSON.stringify(rects[24])};
      const startEl = document.querySelector('.cell[data-i="20"]');
      startEl.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: a.x, clientY: a.y }));
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: b.x, clientY: b.y }));
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: b.x, clientY: b.y }));
      return true;
    })()`);
    await sleep(200);
    const bar = await evalJs(`(() => ({ hidden: document.querySelector('#selectBar').hidden, label: document.querySelector('#selectLabel').textContent }))()`);
    check('拖选后出现加批浮条并识别语段', bar.hidden === false && /语段/.test(bar.label) && /惟吾德馨苔/.test(bar.label), bar.label);
    await evalJs(`document.querySelector('[data-action="add-selection-note"]').click()`);
    await sleep(300);
    const newId = await evalJs(`Marginalia.page().notes.at(-1).id`);
    const afterAdd = await evalJs(`(() => ({
      count: Marginalia.page().notes.length,
      hasEditor: !!document.getElementById('note-text-${newId}'),
      anchor: Marginalia.page().notes.at(-1).a0 + '-' + Marginalia.page().notes.at(-1).a1
    }))()`);
    check('点「加边批」创建第 4 条注且编辑器出现', afterAdd.count === 4 && afterAdd.hasEditor && afterAdd.anchor === '20-25', JSON.stringify(afterAdd));
    // 输入批语（触发防抖重排）
    await evalJs(`(() => {
      const ta = document.getElementById('note-text-${newId}');
      ta.value = '这是浏览器拖选后新写的批语，用来验证输入即重排与变动标记链路。';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await sleep(700);
    const editState = await evalJs(`(() => ({ diffReason: Marginalia.state.diff && Marginalia.state.diff.reason, changes: (Marginalia.state.diff&&Marginalia.state.diff.changes||[]).length }))()`);
    check('撰写批语后触发 edit 重排与变动记录', editState.diffReason === 'edit' && editState.changes >= 0, JSON.stringify(editState));

    // 3. 切到题设样例页：初始右一左一
    await evalJs(`document.querySelector('.page-tab[data-id="scenario"]').click()`);
    await sleep(500);
    const sc0 = await evalJs(`(() => { const l = Marginalia.layout(); return {
      overflow: l.overflow, a: l.placements['sc-a'] && l.placements['sc-a'].edge,
      b: l.placements['sc-b'] && l.placements['sc-b'].edge,
      trayCards: document.querySelectorAll('#pageEndList [data-tray-id]').length
    }; })()`);
    check('要求5 初始：sc-a 右边、sc-b 左边、页末空', sc0.a === 'right' && sc0.b === 'left' && JSON.stringify(sc0.overflow) === '[]' && sc0.trayCards === 0, JSON.stringify(sc0));
    await shot('/tmp/marg-cdp-2-scenario-initial.png');

    // 4. 点击「在左边预留 2 行」
    await evalJs(`document.querySelector('[data-action="sc-reserve"]').click()`);
    await sleep(700);
    const sc1 = await evalJs(`(() => { const l = Marginalia.layout(); return {
      overflow: l.overflow, aEdge: l.placements['sc-a'].edge,
      bEdge: l.placements['sc-b'].edge,
      trayIds: [...document.querySelectorAll('#pageEndList [data-tray-id]')].map(e => e.dataset.trayId),
      stateText: document.querySelector('#scenarioState').textContent,
      diffTypes: (Marginalia.state.diff&&Marginalia.state.diff.changes||[]).map(c=>c.noteId+':'+c.type),
      diffBadge: document.querySelector('#diffCount').textContent
    }; })()`);
    check('要求5 预留后：页末恰好只有 sc-b（后一条），sc-a 仍在右边',
      JSON.stringify(sc1.overflow) === '["sc-b"]' && sc1.aEdge === 'right' && sc1.bEdge === 'page-end' && JSON.stringify(sc1.trayIds) === '["sc-b"]',
      JSON.stringify(sc1));
    check('界面状态文案与变动标记同步标出 sc-b 挪页末', /页末恰有 1 条/.test(sc1.stateText) && sc1.diffTypes.some((x) => x.startsWith('sc-b:to-end')), sc1.stateText + ' | diff=' + sc1.diffTypes.join(','));
    await shot('/tmp/marg-cdp-3-scenario-reserved.png');

    // 5. 自检页报告
    await evalJs(`document.querySelector('.panel-tab[data-tab="check"]').click()`);
    await sleep(300);
    const checksUi = await evalJs(`({ pass: document.querySelectorAll('#checkReport .check-card.pass').length, total: document.querySelectorAll('#checkReport .check-card').length })`);
    check('自检页 6 张卡片全部通过', checksUi.pass === 6 && checksUi.total === 6, JSON.stringify(checksUi));
    await shot('/tmp/marg-cdp-4-checks.png');
    await evalJs(`document.querySelector('.panel-tab[data-tab="notes"]').click()`);

    // 6. 爱莲说页：钉注缩纸冲突 + 释放预览
    await evalJs(`document.querySelector('.page-tab[data-id="p-ailian"]').click()`);
    await sleep(500);
    const pinBefore = await evalJs(`Marginalia.page().notes.find(n=>n.id==='al-n1').pin`);
    check('al-n1 初始带手工钉位（right@13）', !!pinBefore && pinBefore.edge === 'right' && pinBefore.start === 13, JSON.stringify(pinBefore));
    await evalJs(`(() => { const s = document.querySelector('#sizeSlider'); s.value = '12'; s.dispatchEvent(new Event('input',{bubbles:true})); s.dispatchEvent(new Event('change',{bubbles:true})); return true; })()`);
    await sleep(700);
    const conflict = await evalJs(`(() => { const l = Marginalia.layout(); return {
      conflicts: l.conflicts.map(c=>c.noteId),
      pinStill: !!Marginalia.page().notes.find(n=>n.id==='al-n1').pin,
      itemConflict: !!document.querySelector('.note-item[data-note-id="al-n1"].has-conflict'),
      cardConflict: !!document.querySelector('.note-card[data-card-id="al-n1"].conflict'),
      reason: document.querySelector('.note-item[data-note-id="al-n1"] .conflict-box')?.innerText || '',
      preview: document.querySelector('.note-item[data-note-id="al-n1"] .cb-preview')?.textContent || '',
      ghost: !!document.querySelector('.note-card.ghost-preview'),
      ghostLabel: document.querySelector('.note-card.ghost-preview .ghost-label')?.textContent || ''
    }; })()`);
    check('缩到 12 行：al-n1 报冲突且钉意图保留', conflict.conflicts.includes('al-n1') && conflict.pinStill && conflict.itemConflict && conflict.cardConflict, JSON.stringify(conflict));
    check('冲突原因与「试释放一次」预览可见', /超出当前纸高/.test(conflict.reason) && /试释放一次/.test(conflict.preview), conflict.reason.replace(/\n/g, ' / '));
    check('幽灵预览给出释放后位置', /试释放一次/.test(conflict.preview) && /释放后 →/.test(conflict.ghostLabel), conflict.preview + ' | ' + conflict.ghostLabel);
    await shot('/tmp/marg-cdp-5-pin-conflict.png');

    // 7. 采用释放
    await evalJs(`document.querySelector('[data-action="release-pin"][data-id="al-n1"]').click()`);
    await sleep(500);
    const released = await evalJs(`(() => { const l = Marginalia.layout(); return {
      pinGone: !Marginalia.page().notes.find(n=>n.id==='al-n1').pin,
      conflicts: l.conflicts.map(c=>c.noteId),
      itemConflict: !!document.querySelector('.note-item[data-note-id="al-n1"].has-conflict')
    }; })()`);
    check('点「释放钉住并采用试排」后冲突消失', released.pinGone && released.conflicts.length === 0 && !released.itemConflict, JSON.stringify(released));
    await shot('/tmp/marg-cdp-6-released.png');

    // 8. 跨列角标点击跳转（回到陋室铭，点 lm-n3 的第二个端点角标）
    await evalJs(`document.querySelector('.page-tab[data-id="p-loushi"]').click()`);
    await sleep(400);
    const dots = await evalJs(`[...document.querySelectorAll('.anchor-dot[data-id="lm-n3"]')].length`);
    await evalJs(`document.querySelector('.anchor-dot[data-id="lm-n3"]').click()`);
    await sleep(400);
    const focus = await evalJs(`({ tab: document.querySelector('.panel-tab.active')?.dataset.tab, itemFocus: !!document.querySelector('.note-item[data-note-id="lm-n3"].focused'), cardFocus: !!document.querySelector('.note-card[data-card-id="lm-n3"].focused') })`);
    check('跨列任一端角标点击 → 跳到同一条旁注（面板/卡片高亮）', dots === 2 && focus.tab === 'notes' && focus.itemFocus && focus.cardFocus, `dots=${dots} ${JSON.stringify(focus)}`);
  } catch (err) {
    check('浏览器检查脚本未抛异常', false, err.stack || String(err));
  } finally {
    await sleep(300);
    if (pageErrors.length) check('页面无未捕获异常 / console.error', false, pageErrors.slice(0, 5).join(' || '));
    else check('页面无未捕获异常 / console.error', true);
    if (cdp) cdp.close();
    chrome.kill('SIGTERM');
    setTimeout(() => { try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch { /* */ } }, 1000);
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n==== browser check: ${results.length - failed.length}/${results.length} passed ====`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
