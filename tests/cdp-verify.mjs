/* 骨架工坊 零依赖 CDP 端到端自检
 * 直接用 Node 内置 WebSocket 驱动本机 Google Chrome 的远程调试协议，
 * 覆盖：加载/无报错、双向选中、添加/改名/撤销、三落点层级提示、
 *       非法层级与锁定原因、两组批量移动、Esc 取消、键盘移动与撤销恢复
 *       折叠/选中、刷新持久化、导出/导入往返与树-画布对应、指南弹窗。
 * 运行：node tests/cdp-verify.mjs
 */
'use strict';

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const REPO = path.resolve(__dirname, '..');
const OUT = '/tmp/skel-cdp';
const PORT = 8124;
const CDP_PORT = 9333;
const BASE = `http://127.0.0.1:${PORT}/`;
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function httpJson(url, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => { try { resolve(JSON.parse(data)); } catch (e) { reject(new Error(data.slice(0, 200))); } });
    });
    req.on('error', reject);
    req.end();
  });
}

const results = [];
function check(name, cond, extra = '') {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ::  ' + extra : ''}`);
  if (!cond) process.exitCode = 1;
}

function shape(doc) {
  return {
    id: doc.id, type: doc.type, name: doc.name, locked: !!doc.locked,
    layout: doc.layout || null, text: doc.text ?? null, height: doc.height ?? null,
    variant: doc.variant ?? null, children: (doc.children || []).map(shape),
  };
}
function findInDoc(doc, id) {
  if (doc.id === id) return doc;
  for (const c of doc.children || []) { const r = findInDoc(c, id); if (r) return r; }
  return null;
}
function parentId(doc, id) {
  for (const c of doc.children || []) { if (c.id === id) return doc.id; const r = parentId(c, id); if (r) return r; }
  return null;
}
const rootOrder = (st) => st.doc.children.map((c) => c.id);
const childIds = (st, id) => findInDoc(st.doc, id).children.map((c) => c.id);

async function main() {
  const server = spawn('node', [path.join(REPO, 'server.js'), String(PORT)], { cwd: REPO });
  server.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
  await sleep(800);

  const profileDir = '/tmp/skel-cdp-chrome-profile';
  fs.rmSync(profileDir, { recursive: true, force: true });
  const chrome = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--disable-gpu', 'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  chrome.stderr.on('data', () => {});

  let version;
  for (let i = 0; i < 50; i++) {
    try { version = await httpJson(`http://127.0.0.1:${CDP_PORT}/json/version`); break; }
    catch { await sleep(250); }
  }
  if (!version) throw new Error('Chrome CDP 未就绪');

  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  let msgId = 0;
  const pending = new Map();
  const sessionHandlers = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
      else p.resolve(msg.result);
    } else if (msg.sessionId && sessionHandlers.has(msg.sessionId)) {
      sessionHandlers.get(msg.sessionId)(msg);
    }
  });

  function cmd(method, params = {}, sessionId) {
    const id = ++msgId;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); ws.send(JSON.stringify(payload)); });
  }

  const { targetId } = await cmd('Target.createTarget', { url: BASE });
  const attach = await cmd('Target.attachToTarget', { targetId, flatten: true });
  const sid = attach.sessionId;
  const consoleErrors = [];
  const pageErrors = [];
  sessionHandlers.set(sid, (msg) => {
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      consoleErrors.push(msg.params.args.map((a) => a.value || a.description || '').join(' '));
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      pageErrors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
    }
  });
  await cmd('Page.enable', {}, sid);
  await cmd('Runtime.enable', {}, sid);
  await cmd('DOM.enable', {}, sid);
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sid);

  async function evalJs(expression) {
    const r = await cmd('Runtime.evaluate', { expression, returnByValue: true }, sid);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
  async function waitReady() {
    for (let i = 0; i < 60; i++) {
      try { if (await evalJs(`!!window.__skeleton`)) return; } catch { /* 导航中执行上下文重建 */ }
      await sleep(120);
    }
    throw new Error('应用未就绪');
  }
  await waitReady();
  await sleep(300);

  /* ---------- 输入原语 ---------- */
  async function mouse(type, x, y, buttons = 0, button = 'left', modifiers = 0, clickCount = 0) {
    await cmd('Input.dispatchMouseEvent', {
      type, x, y,
      button: type === 'mouseMoved' ? (buttons ? 'left' : 'none') : button,
      buttons, clickCount, modifiers,
    }, sid);
  }
  async function clickAt(x, y, modifiers = 0) {
    await mouse('mouseMoved', x, y, 0, 'none', modifiers);
    await sleep(30);
    await mouse('mousePressed', x, y, 1, 'left', modifiers, 1);
    await sleep(25);
    await mouse('mouseReleased', x, y, 0, 'left', modifiers, 1);
    await sleep(160);
  }
  async function keyPress(key, code, vk, modifiers = 0) {
    await cmd('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, modifiers }, sid);
    await cmd('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers }, sid);
    await sleep(160);
  }
  async function rectOf(selector, scroll = true) {
    return evalJs(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      ${scroll ? "el.scrollIntoView({ block: 'center', inline: 'nearest' });" : ''}
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2 };
    })()`);
  }
  async function clickSelector(selector, modifiers = 0) {
    const g = await rectOf(selector);
    if (!g) throw new Error('找不到元素 ' + selector);
    await sleep(100);
    const g2 = await rectOf(selector, false);
    await clickAt(g2.cx, g2.cy, modifiers);
    return g2;
  }
  async function drag(selFrom, selTo, zone = 'center') {
    const gf = await rectOf(selFrom);
    if (!gf) throw new Error('起点不存在 ' + selFrom);
    await sleep(120);
    const gt = await rectOf(selTo);
    if (!gt) throw new Error('终点不存在 ' + selTo);
    let tx = gt.cx, ty = gt.cy;
    if (zone === 'top') ty = gt.y + 5;
    if (zone === 'bottom') ty = gt.y + gt.h - 5;
    if (zone === 'head-center') {
      const h = await evalJs(`(() => {
        const t = document.querySelector(${JSON.stringify(selTo)});
        const h = t.querySelector(':scope > .cv-card-head');
        const r = h.getBoundingClientRect();
        return { cx: r.x + r.width / 2, cy: r.y + r.height / 2 };
      })()`);
      tx = h.cx; ty = h.cy;
    }
    const gf2 = await rectOf(selFrom, false);
    await mouse('mouseMoved', gf2.cx, gf2.cy);
    await sleep(60);
    await mouse('mousePressed', gf2.cx, gf2.cy, 1);
    const N = 14;
    for (let i = 1; i <= N; i++) {
      await mouse('mouseMoved', gf2.cx + (tx - gf2.cx) * (i / N), gf2.cy + (ty - gf2.cy) * (i / N), 1);
      await sleep(16);
    }
    await sleep(180);
    return { tx, ty };
  }
  async function releaseAt(p) { await mouse('mouseReleased', p.tx, p.ty, 0); await sleep(260); }
  const state = () => evalJs('window.__skeleton.state()');
  const marker = (sel) => evalJs(`(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return null;
    return { text: el.dataset.hintText || '', b: el.classList.contains('hint-before'),
      a: el.classList.contains('hint-after'), i: el.classList.contains('hint-inside'),
      x: el.classList.contains('hint-invalid') };
  })()`);
  async function shot(name) {
    const r = await cmd('Page.captureScreenshot', { format: 'png' }, sid);
    fs.writeFileSync(path.join(OUT, name), Buffer.from(r.data, 'base64'));
  }
  const reset = async () => { await evalJs('window.__skeleton.resetSeed()'); await sleep(250); };

  try {
    /* 0 初始 */
    let st = await state();
    check('全程无页面脚本异常', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '));
    check('初始无 console.error', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
    check('5 个顶层节点', JSON.stringify(rootOrder(st)) === JSON.stringify(['locked-nav', 'hero', 'features', 'cta', 'locked-footer']), rootOrder(st).join(','));
    check('两层嵌套 card-a/card-b', JSON.stringify(childIds(st, 'features')) === JSON.stringify(['card-a', 'card-b']));
    check('初始选中 hero', JSON.stringify(st.selection) === JSON.stringify(['hero']));
    const counts = await evalJs(`({ tree: document.querySelectorAll('#tree-scroll .tree-row').length, canvas: document.querySelectorAll('#canvas-paper [data-node-id]').length })`);
    check('树/画布节点数均为 23', counts.tree === 23 && counts.canvas === 23, JSON.stringify(counts));
    check('初始两侧高亮 hero',
      await evalJs(`document.querySelector('#tree-scroll .tree-row[data-node-id="hero"]').classList.contains('is-selected')`) &&
      await evalJs(`document.querySelector('#canvas-paper .cv-card[data-node-id="hero"]').classList.contains('is-selected')`));
    await shot('01-initial.png');

    /* 1 双向选中 */
    await clickSelector('#tree-scroll .tree-row[data-node-id="card-a"]');
    st = await state();
    check('树选 card-a', st.selection[0] === 'card-a');
    check('画布 card-a 同步高亮', await evalJs(`document.querySelector('#canvas-paper .cv-card[data-node-id="card-a"]').classList.contains('is-selected')`));
    await clickSelector('#canvas-paper .cv-card[data-node-id="cta"] .cv-card-head');
    st = await state();
    check('画布标题栏选 cta', st.selection[0] === 'cta', JSON.stringify(st.selection));
    check('树 cta 同步高亮', await evalJs(`document.querySelector('#tree-scroll .tree-row[data-node-id="cta"]').classList.contains('is-selected')`));
    check('属性面板名称=行动区', await evalJs(`document.querySelector('#inspector input[data-field="name"]').value`) === '行动区');

    /* 2 添加 + 面板改名（验证点击输入框不被重渲染打断）+ 撤销 */
    const ctaBefore = childIds(st, 'cta').length;
    await clickSelector('.palette-tile[data-palette-type="heading"]');
    await sleep(150);
    st = await state();
    const newId = st.selection[0];
    check('组件库标题加入 cta', childIds(st, 'cta').length === ctaBefore + 1, `cta=${childIds(st, 'cta').join(',')}`);
    check('新节点为 heading', findInDoc(st.doc, newId).type === 'heading');
    await clickSelector('#inspector input[data-field="name"]');
    check('点击名称输入框后焦点在输入框', await evalJs(`document.activeElement === document.querySelector('#inspector input[data-field="name"]')`));
    await evalJs(`(() => { const i = document.querySelector('#inspector input[data-field="name"]'); i.value = '新标题改名'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); i.blur(); })()`);
    await sleep(200);
    st = await state();
    check('属性改名生效', findInDoc(st.doc, newId).name === '新标题改名', findInDoc(st.doc, newId).name);
    await keyPress('z', 'KeyZ', 90, 2); // Ctrl+Z 撤销改名
    await sleep(150);
    st = await state();
    check('撤销改名', findInDoc(st.doc, newId) && findInDoc(st.doc, newId).name === '标题');
    await keyPress('z', 'KeyZ', 90, 2); // 撤销添加
    await sleep(200);
    st = await state();
    check('撤销添加后 cta 子项恢复', childIds(st, 'cta').length === ctaBefore);
    check('cta 名称未受影响', findInDoc(st.doc, 'cta').name === '行动区');

    /* 3 三落点 */
    await reset();
    let p = await drag('#tree-scroll .tree-row[data-node-id="hero"]', '#tree-scroll .tree-row[data-node-id="cta"]', 'top');
    let mk = await marker('#tree-scroll .tree-row[data-node-id="cta"]');
    check('组前标记+层级文案', mk && mk.b && /之前/.test(mk.text) && /第 2 层/.test(mk.text), JSON.stringify(mk));
    await releaseAt(p);
    st = await state();
    check('组前移动生效', JSON.stringify(rootOrder(st)) === JSON.stringify(['locked-nav', 'features', 'hero', 'cta', 'locked-footer']), rootOrder(st).join(','));
    await keyPress('z', 'KeyZ', 90, 2);
    await sleep(150);
    st = await state();
    check('撤销组前', JSON.stringify(rootOrder(st)) === JSON.stringify(['locked-nav', 'hero', 'features', 'cta', 'locked-footer']));

    p = await drag('#tree-scroll .tree-row[data-node-id="hero"]', '#tree-scroll .tree-row[data-node-id="features"]', 'bottom');
    mk = await marker('#tree-scroll .tree-row[data-node-id="features"]');
    check('组后标记+层级文案', mk && mk.a && /之后/.test(mk.text) && /第 2 层/.test(mk.text), JSON.stringify(mk));
    await releaseAt(p);
    st = await state();
    check('组后移动生效', JSON.stringify(rootOrder(st)) === JSON.stringify(['locked-nav', 'features', 'hero', 'cta', 'locked-footer']));
    await keyPress('z', 'KeyZ', 90, 2);
    await sleep(150);

    p = await drag('#tree-scroll .tree-row[data-node-id="hero"]', '#tree-scroll .tree-row[data-node-id="features"]', 'center');
    mk = await marker('#tree-scroll .tree-row[data-node-id="features"]');
    check('组内标记+第3层', mk && mk.i && /组内/.test(mk.text) && /第 3 层/.test(mk.text), JSON.stringify(mk));
    const ghost = await evalJs(`document.querySelector('#ghost-hint').textContent`);
    check('幽灵提示同步层级', /第 3 层/.test(ghost), ghost);
    await releaseAt(p);
    st = await state();
    check('hero 进入 features 且子项完整', JSON.stringify(childIds(st, 'features')) === JSON.stringify(['card-a', 'card-b', 'hero']) &&
      JSON.stringify(childIds(st, 'hero')) === JSON.stringify(['hero-title', 'hero-sub', 'hero-cta']));
    await keyPress('z', 'KeyZ', 90, 2);
    await sleep(150);

    /* 4 非法层级 / 锁定 */
    await reset();
    const depth0 = (await state()).undoDepth;
    p = await drag('#tree-scroll .tree-row[data-node-id="features"]', '#tree-scroll .tree-row[data-node-id="card-a"]', 'center');
    mk = await marker('#tree-scroll .tree-row[data-node-id="card-a"]');
    check('拖向子分组 invalid + 原因', mk && mk.x && /子分组/.test(mk.text), JSON.stringify(mk));
    await releaseAt(p);
    await sleep(200);
    st = await state();
    check('非法拖放不改结构/不进历史', JSON.stringify(rootOrder(st)) === JSON.stringify(['locked-nav', 'hero', 'features', 'cta', 'locked-footer']) && st.undoDepth === depth0);
    const toastErr = await evalJs(`Array.from(document.querySelectorAll('.toast.error')).map(t=>t.textContent).pop() || ''`);
    check('toast 说明子分组原因', /子分组/.test(toastErr), toastErr);

    p = await drag('#tree-scroll .tree-row[data-node-id="hero"]', '#tree-scroll .tree-row[data-node-id="locked-nav"]', 'center');
    mk = await marker('#tree-scroll .tree-row[data-node-id="locked-nav"]');
    check('锁定目标 invalid + 原因', mk && mk.x && /锁定/.test(mk.text), JSON.stringify(mk));
    await releaseAt(p);
    await sleep(200);
    st = await state();
    check('拖入锁定区不改结构', JSON.stringify(rootOrder(st)) === JSON.stringify(['locked-nav', 'hero', 'features', 'cta', 'locked-footer']));

    p = await drag('#tree-scroll .tree-row[data-node-id="locked-nav"]', '#tree-scroll .tree-row[data-node-id="hero"]', 'center');
    mk = await marker('#tree-scroll .tree-row[data-node-id="hero"]');
    check('锁定源拖动给原因', mk && mk.x && /锁定/.test(mk.text), JSON.stringify(mk));
    await releaseAt(p);
    await sleep(150);

    /* 5 两组批量移动到画布 features 组内 */
    await reset();
    await evalJs('window.__skeleton.select([])');
    await clickSelector('#tree-scroll .tree-row[data-node-id="hero"]', 2); // Ctrl
    await sleep(80);
    await clickSelector('#tree-scroll .tree-row[data-node-id="cta"]', 2);
    await sleep(150);
    st = await state();
    check('Ctrl+点击选中两组', JSON.stringify(st.selection) === JSON.stringify(['hero', 'cta']), JSON.stringify(st.selection));
    await rectOf('#canvas-paper .cv-card[data-node-id="features"]');
    await sleep(200);
    p = await drag('#tree-scroll .tree-row[data-node-id="hero"]', '#canvas-paper .cv-card[data-node-id="features"]', 'head-center');
    const mkC = await marker('#canvas-paper .cv-card[data-node-id="features"]');
    const mkT = await marker('#tree-scroll .tree-row[data-node-id="features"]');
    check('拖动中画布标记组内+第3层', mkC && mkC.i && /第 3 层/.test(mkC.text), JSON.stringify(mkC));
    check('拖动中树同步组内标记', mkT && mkT.i, JSON.stringify(mkT));
    await releaseAt(p);
    await sleep(300);
    st = await state();
    check('两组进入 features 且顺序保持', JSON.stringify(childIds(st, 'features')) === JSON.stringify(['card-a', 'card-b', 'hero', 'cta']), childIds(st, 'features').join(','));
    check('顶层剩 nav/features/footer', JSON.stringify(rootOrder(st)) === JSON.stringify(['locked-nav', 'features', 'locked-footer']), rootOrder(st).join(','));
    check('hero/cta 子项与顺序保持',
      JSON.stringify(childIds(st, 'hero')) === JSON.stringify(['hero-title', 'hero-sub', 'hero-cta']) &&
      JSON.stringify(childIds(st, 'cta')) === JSON.stringify(['cta-title', 'cta-btn']));
    check('移动后选中仍是两组', JSON.stringify(st.selection) === JSON.stringify(['hero', 'cta']));
    check('画布与树都渲染了移动后的两组',
      (await evalJs(`document.querySelectorAll('#canvas-paper .cv-card[data-node-id="hero"], #canvas-paper .cv-card[data-node-id="cta"]').length`)) === 2 &&
      (await evalJs(`document.querySelectorAll('#tree-scroll .tree-row[data-node-id="hero"], #tree-scroll .tree-row[data-node-id="cta"]').length`)) === 2);
    await evalJs(`document.querySelector('#canvas-paper .cv-card[data-node-id="features"]').scrollIntoView({block:'center'})`);
    await sleep(200);
    await shot('02-multi-move.png');

    /* 6 Esc 取消 */
    await reset();
    const seedJson = JSON.stringify((await state()).doc);
    await evalJs('window.__skeleton.select([])');
    await clickSelector('#tree-scroll .tree-row[data-node-id="hero"]', 2);
    await sleep(60);
    await clickSelector('#tree-scroll .tree-row[data-node-id="cta"]', 2);
    await sleep(120);
    await rectOf('#canvas-paper .cv-card[data-node-id="features"]');
    await sleep(150);
    p = await drag('#tree-scroll .tree-row[data-node-id="hero"]', '#canvas-paper .cv-card[data-node-id="features"]', 'head-center');
    await keyPress('Escape', 'Escape', 27);
    await sleep(150);
    await releaseAt(p);
    await sleep(300);
    st = await state();
    check('Esc 后文档与示例一致', JSON.stringify(shape(st.doc)) === JSON.stringify(shape(JSON.parse(seedJson))));
    check('Esc 后选中仍是两组', JSON.stringify(st.selection) === JSON.stringify(['hero', 'cta']));
    check('Esc 后标记清除', (await evalJs(`document.querySelectorAll('.hint-before,.hint-after,.hint-inside,.hint-invalid').length`)) === 0);
    await shot('03-after-cancel.png');

    /* 7 键盘移动 + 撤销恢复折叠/选中 */
    await reset();
    await clickSelector('#tree-scroll .tree-row[data-node-id="card-a"] .tree-chevron');
    await sleep(200);
    st = await state();
    check('card-a 折叠', st.collapsed['card-a'] === true);
    check('折叠后 card-a 子行消失', (await evalJs(`document.querySelectorAll('#tree-scroll .tree-row[data-node-id="card-a-title"]').length`)) === 0);
    await clickSelector('#tree-scroll .tree-row[data-node-id="card-b"]');
    await sleep(120);
    await keyPress('ArrowUp', 'ArrowUp', 38);
    await sleep(250);
    st = await state();
    check('键盘↑交换顺序', JSON.stringify(childIds(st, 'features')) === JSON.stringify(['card-b', 'card-a']), childIds(st, 'features').join(','));
    check('移动后选中 card-b 且折叠保持', st.selection[0] === 'card-b' && st.collapsed['card-a'] === true);
    await shot('04-keyboard-move.png');
    await keyPress('z', 'KeyZ', 90, 2);
    await sleep(250);
    st = await state();
    check('撤销恢复顺序/折叠/选中',
      JSON.stringify(childIds(st, 'features')) === JSON.stringify(['card-a', 'card-b']) &&
      st.collapsed['card-a'] === true && st.selection[0] === 'card-b',
      JSON.stringify({ order: childIds(st, 'features'), col: st.collapsed['card-a'], sel: st.selection }));
    check('撤销后 card-a 子行仍隐藏', (await evalJs(`document.querySelectorAll('#tree-scroll .tree-row[data-node-id="card-a-title"]').length`)) === 0);
    await keyPress('ArrowRight', 'ArrowRight', 39);
    await sleep(250);
    st = await state();
    check('键盘→嵌入 card-a', parentId(st.doc, 'card-b') === 'card-a');
    await keyPress('z', 'KeyZ', 90, 2);
    await sleep(250);
    st = await state();
    check('降级撤销恢复父级与折叠', parentId(st.doc, 'card-b') === 'features' && st.collapsed['card-a'] === true);
    await keyPress('Z', 'KeyZ', 90, 10); // Ctrl+Shift+Z 重做
    await sleep(250);
    st = await state();
    check('重做再次嵌入', parentId(st.doc, 'card-b') === 'card-a');
    await keyPress('z', 'KeyZ', 90, 2);
    await sleep(150);

    /* 8 刷新持久化 */
    await reset();
    await clickSelector('#tree-scroll .tree-row[data-node-id="hero"]');
    await sleep(100);
    await clickSelector('.palette-tile[data-palette-type="text"]');
    await sleep(250);
    st = await state();
    const persistedNewId = st.selection[0];
    check('localStorage 已写入', (await evalJs(`!!localStorage.getItem('skeleton-forge:v1')`)));
    await cmd('Page.navigate', { url: BASE }, sid);
    await waitReady();
    await sleep(300);
    st = await state();
    check('刷新后新增文本仍在 hero', !!findInDoc(st.doc, persistedNewId) && parentId(st.doc, persistedNewId) === 'hero');
    check('刷新后选中恢复', st.selection[0] === persistedNewId, JSON.stringify(st.selection));
    check('刷新后树/画布节点数一致',
      (await evalJs(`document.querySelectorAll('#tree-scroll .tree-row').length`)) ===
      (await evalJs(`document.querySelectorAll('#canvas-paper [data-node-id]').length`)));

    /* 9 导出 / 导入往返（CDP 下载 + DOM.setFileInputFiles） */
    try { await cmd('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: OUT, eventsEnabled: true }); }
    catch { await cmd('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: OUT }, sid); }
    const beforeFiles = new Set(fs.readdirSync(OUT).filter((f) => f.startsWith('skeleton-page-')));
    await clickSelector('#btn-export');
    let exportFile = null;
    for (let i = 0; i < 60; i++) {
      const f = fs.readdirSync(OUT).find((f) => f.startsWith('skeleton-page-') && !beforeFiles.has(f) && f.endsWith('.json'));
      if (f) { exportFile = path.join(OUT, f); break; }
      await sleep(200);
    }
    check('导出 JSON 文件已下载', !!exportFile, exportFile || '');
    const exported = JSON.parse(fs.readFileSync(exportFile, 'utf8'));
    check('导出文件含 doc/ui', !!exported.doc && Array.isArray(exported.doc.children) && !!exported.ui);
    await reset();
    const docNode = await cmd('DOM.getDocument', { depth: -1, pierce: false }, sid);
    const inputNode = await cmd('DOM.querySelector', { nodeId: docNode.root.nodeId, selector: '#import-file' }, sid);
    await cmd('DOM.setFileInputFiles', { files: [exportFile], nodeId: inputNode.nodeId }, sid);
    await sleep(600);
    st = await state();
    check('导入后结构与导出一致', JSON.stringify(shape(st.doc)) === JSON.stringify(shape(exported.doc)));
    const corr = await evalJs(`(() => {
      const ids = [];
      (function collect(n){ ids.push(n.id); (n.children||[]).forEach(collect); })(window.__skeleton.state().doc);
      const mt = [], mc = [];
      for (const id of ids) {
        if (!document.querySelector('#tree-scroll .tree-row[data-node-id="' + id + '"]')) mt.push(id);
        if (!document.querySelector('#canvas-paper[data-node-id="' + id + '"], #canvas-paper [data-node-id="' + id + '"]')) mc.push(id);
      }
      return { total: ids.length, mt, mc };
    })()`);
    check('导入后树节点一一对应', corr.mt.length === 0, `missing=${corr.mt.join(',')}`);
    check('导入后画布节点一一对应', corr.mc.length === 0, `missing=${corr.mc.join(',')}`);
    check('往返后 hero 含刷新前新增文本(4 子项)', findInDoc(exported.doc, 'hero').children.length === 4);

    /* 10 指南弹窗 + 终屏 */
    await clickSelector('#btn-help');
    await sleep(250);
    check('指南弹窗打开', await evalJs(`document.querySelectorAll('#help-modal.open').length`) === 1);
    await shot('05-help.png');
    await clickSelector('#help-close');
    await sleep(200);
    check('指南可关闭', await evalJs(`document.querySelectorAll('#help-modal.open').length`) === 0);
    await evalJs(`window.scrollTo(0,0)`);
    await shot('06-final.png');

    check('全程无页面脚本异常（汇总）', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
    check('全程无 console.error（汇总）', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
  } catch (err) {
    console.error('自检脚本异常:', err && err.stack || err);
    check('脚本执行未中断', false, String(err && err.message || err));
    try { await shot('error.png'); } catch {}
  } finally {
    await sleep(200);
    ws.close();
    chrome.kill('SIGKILL');
    server.kill();
    const passed = results.filter((r) => r.ok).length;
    console.log(`\n===== ${passed}/${results.length} 项通过 =====`);
    process.exit(process.exitCode || 0);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
