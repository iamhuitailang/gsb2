#!/usr/bin/env node
/*
 * selftest.mjs —— 无头 Chrome 自测驱动（零依赖，Node >= 22 内置 WebSocket/fetch）
 *
 * 做四件事：
 * 1. 启动 headless Chrome，打开 demo/index.html?selfcheck=1，等待重放断言结果；
 * 2. 补充交互核对：虚拟化行数、键盘移动、视角槽位刷新恢复、丢失记录提示、5000 设备大数据量；
 * 3. 截取两张截图到 tools/shots/ 供人工查看；
 * 4. 全部通过退出码 0，否则 1。
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..'); // 仓库根
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const profile = mkdtempSync(join(tmpdir(), 'demo-selftest-'));
const shotDir = join(ROOT, 'tools', 'shots');
mkdirSync(shotDir, { recursive: true });

const chrome = spawn(CHROME, [
  '--headless=new',
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
  '--remote-debugging-port=0',
  '--window-size=1440,920',
  '--user-data-dir=' + profile,
  'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] });

let wsUrl = '';
chrome.stderr.on('data', (chunk) => {
  const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(String(chunk));
  if (m) wsUrl = m[1];
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const deadline = async (ms, label) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (wsUrl) return;
    await sleep(50);
  }
  throw new Error('等待 Chrome 启动超时：' + label);
};

let msgId = 0;
const pending = new Map();
function cdp(ws) {
  return (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
function attach(ws) {
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    }
  });
}

const checks = [];
function check(name, cond, detail) {
  checks.push({ name, ok: !!cond, detail: detail ?? '' });
  console.log((cond ? '  ✓ ' : '  ✗ ') + name + (detail ? ' — ' + detail : ''));
}

async function evalJs(send, expression, awaitPromise = true) {
  const r = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise,
  });
  if (r.exceptionDetails) {
    throw new Error('页面异常: ' + JSON.stringify(r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  }
  return r.result.value;
}

async function main() {
  await deadline(15000, 'DevTools endpoint');
  const port = /ws:\/\/127\.0\.0\.1:(\d+)\//.exec(wsUrl)[1];
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const pageTarget = targets.find((t) => t.type === 'page');
  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  const send = cdp(ws);
  attach(ws);
  await send('Page.enable');
  await send('Runtime.enable');

  const demoUrl = pathToFileURL(join(ROOT, 'demo', 'index.html')).href + '?selfcheck=1';
  const plainUrl = pathToFileURL(join(ROOT, 'demo', 'index.html')).href;

  /* ---------- 1. 重放断言 ---------- */
  console.log('\n[1] 页面内重放脚本断言');
  await send('Page.navigate', { url: demoUrl });
  const t0 = Date.now();
  let result = null;
  while (Date.now() - t0 < 30000) {
    result = await evalJs(send, 'window.__SELFTEST_RESULT__ || null', false);
    if (result) break;
    await sleep(300);
  }
  if (!result) throw new Error('重放在 30s 内未完成');
  console.log(`    重放断言 ${result.passed}/${result.total} 通过` +
    (result.failed ? `，失败 ${result.failed}` : ''));
  check('重放全部断言通过', result.failed === 0,
    result.entries.filter((e) => e.assert === 'fail').map((e) => e.assertion).join(' | '));

  // 打印重放记录的关键快照，供人工核对“可见序号 / 焦点 / 已渲染行数”
  console.log('\n    重放快照（步骤 → 首可见序号 / 焦点 / 选中 / 已渲染DOM行 / scrollTop）：');
  for (const e of result.entries) {
    if (e.kv) {
      console.log('    步骤' + (e.step ?? '*') + ': ' +
        e.kv['首可见序号'] + ' | 焦点=' + e.kv['焦点项'] +
        ' | 选中=' + e.kv['选中项'] + ' | DOM行=' + e.kv['已渲染DOM行'] +
        ' | scrollTop=' + e.kv['scrollTop'] + ' — ' + e.msg);
    }
  }

  // 后续交互测试使用不带 selfcheck 的普通页面，避免自动重放改写状态
  await send('Page.navigate', { url: plainUrl });
  await sleep(600);

  /* ---------- 2. 虚拟化与大数据量 ---------- */
  console.log('\n[2] 虚拟化 / 大数据量');
  const big = await evalJs(send, `(async () => {
    const sel = document.getElementById('deviceCount');
    sel.value = '5000';
    sel.dispatchEvent(new Event('change'));
    await new Promise(r => setTimeout(r, 400));
    document.getElementById('expandAll').click();
    await new Promise(r => setTimeout(r, 400));
    const d = window.__demo;
    const snap = d.list.getVisibleSnapshot();
    return {
      total: snap.total,
      rendered: snap.rendered,
      layerHeight: document.getElementById('layer').style.height,
      scrollable: d.list.totalHeight > d.list.viewport.clientHeight,
    };
  })()`);
  check('5000 设备全部展开后总行数约 4 万', big.total > 35000, 'total=' + big.total);
  check('DOM 实际渲染行数被压在 120 以内', big.rendered < 120, 'rendered=' + big.rendered);
  check('占位层总高度正确、可滚动', big.scrollable, 'layerHeight=' + big.layerHeight);

  /* ---------- 3. 键盘操作把目标滚入可见区 ---------- */
  console.log('\n[3] 键盘操作');
  const kb = await evalJs(send, `(async () => {
    const vp = document.getElementById('viewport');
    vp.focus();
    const before = window.__demo.state.focusKey;
    for (let i = 0; i < 40; i++) {
      vp.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    }
    await new Promise(r => setTimeout(r, 100));
    const after = window.__demo.state.focusKey;
    const visible = window.__demo.list.isKeyVisible(after);
    // 直接按键查找
    vp.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 50));
    const typed = window.__demo.state.focusKey;
    return { before, after, moved: before !== after, visible, typed };
  })()`);
  check('方向键移动焦点', kb.moved, kb.before + ' → ' + kb.after);
  check('移动后目标在可见区内', kb.visible, kb.after);
  check('直接按键查找可定位', /^D-/.test(kb.typed), 'typed focus=' + kb.typed);

  /* ---------- 4. 视角槽位：保存 → 刷新 → 独立恢复 ---------- */
  console.log('\n[4] 视角槽位与刷新恢复');
  const slot = await evalJs(send, `(async () => {
    // 造一个与槽位不同的当前视角，再保存槽 1
    const f = document.getElementById('statusFilter');
    f.value = 'fault'; f.dispatchEvent(new Event('change'));
    document.getElementById('save1').click();
    const saved = JSON.parse(localStorage.getItem('device-check-demo-v1')).slots['1'];
    // 改成别的过滤，刷新后应自动回到槽 1
    f.value = 'normal'; f.dispatchEvent(new Event('change'));
    return { savedFilter: saved.statusFilter, savedSelected: saved.selectedKey };
  })()`);
  await send('Page.navigate', { url: plainUrl });
  await sleep(800);
  const restored = await evalJs(send, `({
    filter: window.__demo.state.statusFilter,
    selected: window.__demo.state.selectedKey,
    noticeHidden: document.getElementById('notice').hidden,
  })`, false);
  check('刷新后恢复保存的过滤状态', restored.filter === 'fault', 'filter=' + restored.filter);
  check('刷新后选中身份按 id 恢复', restored.selected === slot.savedSelected,
    restored.selected + ' === ' + slot.savedSelected);

  // 两套视角独立性：槽 2 保存另一套，分别切换互不串
  const independent = await evalJs(send, `(async () => {
    const f = document.getElementById('statusFilter');
    f.value = 'warning'; f.dispatchEvent(new Event('change'));
    await new Promise(r => setTimeout(r, 100));
    document.getElementById('save2').click();
    document.getElementById('load1').click();
    await new Promise(r => setTimeout(r, 200));
    const v1 = window.__demo.state.statusFilter;
    document.getElementById('load2').click();
    await new Promise(r => setTimeout(r, 200));
    const v2 = window.__demo.state.statusFilter;
    return { v1, v2 };
  })()`);
  check('两套视角独立恢复', independent.v1 === 'fault' && independent.v2 === 'warning',
    JSON.stringify(independent));

  /* ---------- 5. 刷新时记录已不存在 → 定位提示 ---------- */
  console.log('\n[5] 丢失记录的定位提示');
  await evalJs(send, `(() => {
    const store = JSON.parse(localStorage.getItem('device-check-demo-v1'));
    // 槽位可能是在 5000 设备数据集下保存的，显式切回 1000，使 D-9999 确实不存在
    store.slots['1'].selectedKey = 'D-9999-C07';
    store.slots['1'].focusKey = 'D-9999-C07';
    store.slots['1'].deviceCount = 1000;
    store.slots['1'].seed = 20261202;
    store.meta.lastSlot = '1';
    localStorage.setItem('device-check-demo-v1', JSON.stringify(store));
  })()`);
  await send('Page.navigate', { url: plainUrl });
  await sleep(800);
  const missing = await evalJs(send, `(() => {
    const n = document.getElementById('notice');
    const btn = n.querySelector('[data-jump]');
    const missingIds = (n.dataset.missing || '').split(',');
    // 以属性 / 类名为准（CDP 序列化时 IDL 的 .hidden 在某些路径下不可靠）
    const shown = n.getAttribute('hidden') == null && n.classList.contains('error');
    if (btn) btn.click();
    return {
      shown,
      mentions: missingIds.includes('D-9999-C07'),
      jumped: window.__demo.state.focusKey && window.__demo.list.isKeyVisible(window.__demo.state.focusKey),
      focus: window.__demo.state.focusKey,
    };
  })()`, false);
  check('不存在的记录在刷新后给出提示', missing.shown && missing.mentions, 'focus=' + missing.focus);
  check('点击后定位到最接近的有效行并滚入可见区', missing.jumped, missing.focus);

  /* ---------- 6. 截图 ---------- */
  console.log('\n[6] 截图');
  await evalJs(send, `(() => {
    const f = document.getElementById('statusFilter');
    f.value = ''; f.dispatchEvent(new Event('change'));
  })()`);
  await sleep(300);
  const shot1 = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(shotDir, '01-list.png'), Buffer.from(shot1.data, 'base64'));

  // 再跑一次重放，截日志面板
  await evalJs(send, `document.getElementById('replayBtn').click()`);
  await sleep(4500);
  const shot2 = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(shotDir, '02-replay.png'), Buffer.from(shot2.data, 'base64'));
  console.log('    截图写入 tools/shots/01-list.png、02-replay.png');

  /* ---------- 汇总 ---------- */
  const failed = checks.filter((c) => !c.ok);
  console.log('\n========================================');
  console.log(`补充核对 ${checks.length - failed.length}/${checks.length} 通过`);
  console.log('========================================');
  ws.close();
  chrome.kill();
  process.exit(failed.length === 0 && result.failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('\n自测驱动失败：', err);
  chrome.kill();
  process.exit(1);
});
