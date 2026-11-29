/* 端到端冒烟（Node 18+，无需第三方依赖）：
 *   node tests/smoke.mjs
 * 通过 CDP 驱动本机 Chrome，真实点击 UI，验证：
 *   检索 → 同义词标记 → 收藏 → 应用修订 → 待确认 → 用户裁决 → 草稿持久化
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';

const CHROME =
  process.env.CHROME_BIN ||
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9222;
const profile = mkdtempSync(join(tmpdir(), 'ref-finder-cdp-'));
const url = 'file://' + resolve('index.html');

const chrome = spawn(CHROME, [
  '--headless=new',
  '--disable-gpu',
  '--no-first-run',
  '--user-data-dir=' + profile,
  `--remote-debugging-port=${PORT}`,
  'about:blank',
]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getWsUrl() {
  for (let i = 0; i < 40; i++) {
    try {
      // 新建一个页面级 target，其 WS 支持 Page/Runtime 域
      const res = await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' });
      const data = await res.json();
      if (data.webSocketDebuggerUrl) return data.webSocketDebuggerUrl;
    } catch {
      await sleep(250);
    }
  }
  throw new Error('Chrome 远程调试端口未就绪');
}

const wsUrl = await getWsUrl();
const ws = new WebSocket(wsUrl);
await new Promise((r) => (ws.onopen = r));

let msgId = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve: res, reject: rej } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
  }
};
function cdp(method, params = {}) {
  const id = ++msgId;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => pending.set(id, { resolve: res, reject: rej }));
}
async function evalJs(expression) {
  const wrapped = `(function(){ return (${expression}); })()`;
  const r = await cdp('Runtime.evaluate', { expression: wrapped, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('页面异常: ' + JSON.stringify(r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result.value;
}
async function evalStmt(statement) {
  const wrapped = `(function(){ ${statement} })()`;
  const r = await cdp('Runtime.evaluate', { expression: wrapped, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('页面异常: ' + JSON.stringify(r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result.value;
}
async function click(selector) {
  await evalJs(`document.querySelector(${JSON.stringify(selector)}).click()`);
}

const checks = [];
function check(name, cond) {
  checks.push([name, !!cond]);
  console.log((cond ? '✔ ' : '✖ ') + name);
}

try {
  await cdp('Page.enable');
  await cdp('Page.navigate', { url });
  await sleep(800);

  // 1. 初始渲染
  check('8 个引用条目', (await evalJs('document.querySelectorAll("#entryList .entry").length')) === 8);
  check('10 个原文段落', (await evalJs('document.querySelectorAll("#docView .para").length')) === 10);
  check('两个同编号小节 3 / A.3 同时存在', await evalJs(`[...document.querySelectorAll('.sec-num')].map(n=>n.textContent).filter(n=>n==='3'||n==='A.3').length === 2`));

  // 2. 同义词检索
  await evalStmt(`
    const i = document.querySelector('#searchInput');
    i.value = '停机';
    i.dispatchEvent(new Event('input', {bubbles:true}));
  `);
  await sleep(400);
  check('同义词检索有结果', (await evalJs('document.querySelectorAll("#resultList .hit").length')) >= 3);
  check('结果中出现同义词标记并说明实际文字', await evalJs(`[...document.querySelectorAll('.badge-syn')].some(b => b.textContent.includes('停止运行'))`));

  // 3. 带标点短句
  await evalStmt(`
    const i = document.querySelector('#searchInput');
    i.value = '每周三 01:00—05:00';
    i.dispatchEvent(new Event('input', {bubbles:true}));
  `);
  await sleep(400);
  check('带标点短句唯一命中 p5', await evalJs(`document.querySelectorAll('#resultList .hit').length === 1 && document.querySelector('[data-goto]').dataset.goto === '0'`));

  // 4. 收藏一条，再换词，收藏保留
  await click('#entryList [data-entry="e1"]');
  await sleep(300);
  await click('#resultList [data-fav="0"]');
  await sleep(200);
  check('收藏计数为 1', (await evalJs('document.querySelectorAll("#favList .fav").length')) === 1);
  await evalStmt(`
    const i = document.querySelector('#searchInput');
    i.value = 'RTO';
    i.dispatchEvent(new Event('input', {bubbles:true}));
  `);
  await sleep(400);
  check('换检索词后收藏仍在', (await evalJs('document.querySelectorAll("#favList .fav").length')) === 1);
  // 顺手收藏 RTO，供后续"目标消失"修订验证
  await click('#resultList [data-fav="0"]');
  check('草稿已写入 localStorage', (await evalJs('!!localStorage.getItem("ref-finder-draft-v1")')) === true);

  // 5. 同名两条目各自收藏不同段落，互不混淆
  await click('#entryList [data-entry="e6"]');
  await sleep(300);
  const e6HitCount = await evalJs('document.querySelectorAll("#resultList .hit").length');
  check('同名条目检索含多个段落命中', e6HitCount >= 2);
  // e6 收藏第一条（p4），e7 收藏 p8 上的命中（索引 2），验证两条同名收藏不会混到一起
  await click('#resultList [data-fav="0"]');
  await click('#entryList [data-entry="e7"]');
  await sleep(300);
  await click('#resultList [data-fav="2"]');
  await sleep(200);
  check('同名条目均带 id 标记', (await evalJs(`document.querySelectorAll('#entryList .dup-tag').length`)) === 2);
  check('收藏总数为 4', (await evalJs('document.querySelectorAll("#favList .fav").length')) === 4);
  check('两条同名收藏锚定不同段落', await evalJs(`
    (() => {
      const draft = JSON.parse(localStorage.getItem('ref-finder-draft-v1'));
      const locs = draft.favorites
        .filter(f => f.entryName === '停机条件')
        .map(f => f.locator.paragraphId);
      return locs.length === 2 && locs[0] !== locs[1] && locs.includes('p4') && locs.includes('p8');
    })()
  `));

  // 6. 应用全部修订：三种状态同时出现
  await click('#applyAllRev');
  await sleep(300);
  const statuses = await evalJs(`[...document.querySelectorAll('#favList .fav')].map(f => f.classList.contains('ambiguous') ? 'ambiguous' : f.classList.contains('missing') ? 'missing' : 'confirmed')`);
  check('修订后三种状态齐备', statuses.includes('confirmed') && statuses.includes('ambiguous') && statuses.includes('missing'));
  check('顶部待确认横幅出现', (await evalJs('!document.querySelector("#recoveryBanner").hidden')) === true);
  check('待确认计数为 2', (await evalJs('document.querySelector("#pendingCount").textContent')) === '2');
  check('ambiguous 卡片给出两个候选', (await evalJs('document.querySelectorAll("#favList .fav.ambiguous .cand").length')) === 2);

  // 7. 用户裁决一个候选
  await click('#favList .fav.ambiguous .cand [data-pick]');
  await sleep(200);
  check('裁决后 ambiguous 清零', (await evalJs('document.querySelectorAll("#favList .fav.ambiguous").length')) === 0);
  check('待确认计数降为 1', (await evalJs('document.querySelector("#pendingCount").textContent')) === '1');

  // 8. missing 卡片解除收藏
  await click('#favList .fav.missing [data-drop]');
  await sleep(200);
  check('解除后无 missing 卡片', (await evalJs('document.querySelectorAll("#favList .fav.missing").length')) === 0);

  // 9. 重新加载，草稿恢复且收藏延续（RTO 已解除，剩 3 条已定位收藏）
  await cdp('Page.navigate', { url });
  await sleep(900);
  check('刷新后收藏恢复为 3 条', (await evalJs('document.querySelectorAll("#favList .fav").length')) === 3);
  check('刷新后全部为已定位', (await evalJs('document.querySelectorAll("#favList .fav:not(.confirmed)").length')) === 0);
  check('刷新后恢复提示出现', (await evalJs('document.querySelector("#toast").textContent.includes("草稿")')) === true);

  console.log(`\n${checks.filter(([, ok]) => ok).length}/${checks.length} 项通过`);
  if (checks.some(([, ok]) => !ok)) process.exitCode = 1;
} catch (err) {
  console.error('冒烟失败：', err);
  process.exitCode = 1;
} finally {
  ws.close();
  chrome.kill();
  for (let k = 0; k < 5; k++) {
    try {
      rmSync(profile, { recursive: true, force: true });
      break;
    } catch {
      await sleep(200);
    }
  }
  setTimeout(() => process.exit(process.exitCode || 0), 200);
}
