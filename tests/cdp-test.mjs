// 无头 Chrome + CDP 验证脚本(零额外依赖,Node >= 22 自带全局 WebSocket/fetch)
// 运行: BASE_URL=http://127.0.0.1:4174 node tests/cdp-test.mjs
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:4173';
const ROW_HEIGHT = 64;
const VIEW_HEIGHT = 430;
const OVERSCAN = 8;
const TOTAL = 120;

let passed = 0;
const failures = [];
function check(name, condition, detail = '') {
  if (condition) { passed += 1; console.log(`  ✓ ${name}`); }
  else { failures.push(name); console.log(`  ✗ ${name} ${detail}`); }
}

const profile = await mkdtemp(join(tmpdir(), 'bag-test-'));
const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  '--window-size=390,680', 'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] });

// 动态调试端口:从 Chrome stderr 里解析实际监听端口,避免与其他任务冲突
const debugPort = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('等待 Chrome 调试端口超时')), 10000);
  chrome.stderr.on('data', chunk => {
    const match = String(chunk).match(/DevTools listening on ws:\/\/[\d.]+:(\d+)\//);
    if (match) { clearTimeout(timer); resolve(Number(match[1])); }
  });
});

async function wsTarget() {
  for (let i = 0; i < 50; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
      const page = list.find(t => t.type === 'page');
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch { /* 等待 Chrome 起来 */ }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('Chrome DevTools 未就绪');
}

const ws = new WebSocket(await wsTarget());
await once(ws, 'open');
let msgId = 0;
const pending = new Map();
ws.addEventListener('message', event => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
  }
});
function send(method, params = {}) {
  const id = ++msgId;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}
const evalJs = async expression => (await send('Runtime.evaluate', {
  expression, returnByValue: true, awaitPromise: true,
})).result.value;

await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', {
  width: 390, height: 680, deviceScaleFactor: 1, mobile: true,
});
await send('Page.navigate', { url: BASE });
await new Promise(r => setTimeout(r, 800));

// 页面内工具:通过真实 input change 流程注入 120 张本地 File;blob 可读性探测
await evalJs(`
  window.__makeBatch = async function (prefix) {
    const dt = new DataTransfer();
    for (let i = 0; i < 120; i += 1) {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="75" height="45">' +
        '<rect width="75" height="45" fill="hsl(' + (i * 3 % 360) + ',60%,45%)"/></svg>';
      dt.items.add(new File([svg], prefix + '-' + String(i).padStart(3, '0') + '.svg',
        { type: 'image/svg+xml' }));
    }
    const input = document.querySelector('#files');
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise(r => setTimeout(r, 20));
  };
  window.__urlAlive = url => new Promise(resolve => {
    const img = new Image();
    img.onload = () => resolve(true);
    img.onerror = () => resolve(false);
    img.src = url;
  });
`);

console.log('1) 单批 120 张:初始挂载与 40 地址上限');
await evalJs(`window.__makeBatch('A')`);
const initial = await evalJs(`({
  items: __bag.itemCount(), mounted: __bag.mountedCount(),
  live: __bag.liveUrlCount(), peak: __bag.liveUrlPeak(),
})`);
check('数据中存在 120 张样片', initial.items === 120, JSON.stringify(initial));
check('初始挂载行数 <= 40', initial.mounted <= 40, JSON.stringify(initial));
check('初始可读 blob 地址 <= 40', initial.live <= 40, JSON.stringify(initial));
check('可读地址数 == 挂载行数', initial.live === initial.mounted, JSON.stringify(initial));

console.log('2) 滚动到任意位置:缩略图/文件名/原顺序正确');
for (const target of [0, 1200, 4000, 7680 - VIEW_HEIGHT, 3000, 640]) {
  const result = await evalJs(`(async () => {
    const scroller = document.querySelector('#attachments');
    scroller.scrollTop = ${target};
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    await new Promise(r => setTimeout(r, 30));
    const rows = [...scroller.querySelectorAll('.row')].map(row => ({
      id: Number(row.dataset.id),
      top: parseFloat(row.style.transform.slice(11)),
      name: row.querySelector('.name').textContent,
      imgSrc: row.querySelector('img').src,
      imgComplete: row.querySelector('img').complete,
    }));
    return {
      scrollTop: scroller.scrollTop,
      live: __bag.liveUrlCount(), mounted: __bag.mountedCount(),
      range: __bag.windowRange(), rows,
    };
  })()`);
  const namesOk = result.rows.every(r => {
    const expectedIndex = Math.round(r.top / ROW_HEIGHT);
    return r.name === 'A-' + String(expectedIndex).padStart(3, '0') + '.svg'
      && r.imgSrc.startsWith('blob:') && r.imgComplete;
  });
  const sorted = result.rows.every((r, i) => i === 0 || r.top > result.rows[i - 1].top);
  // 挂载集合必须与窗口区间 [start, end) 精确一致,位置逐行对齐
  const { start, end } = result.range;
  const exactRange = result.rows.length === end - start
    && result.rows.every((r, i) => r.top === (start + i) * ROW_HEIGHT);
  // 可视区必须被挂载行完整覆盖(允许 overscan 外延,不允许可视区有空洞)
  const firstVisible = Math.floor(result.scrollTop / ROW_HEIGHT);
  const lastVisible = Math.min(TOTAL, Math.ceil((result.scrollTop + VIEW_HEIGHT) / ROW_HEIGHT));
  const visibleCovered = start <= firstVisible && end >= lastVisible;
  // 所有挂载行只能落在 overscan 允许的扩展范围内
  const withinOverscan = result.rows.every(r =>
    r.top + ROW_HEIGHT > result.scrollTop - OVERSCAN * ROW_HEIGHT
    && r.top < result.scrollTop + VIEW_HEIGHT + OVERSCAN * ROW_HEIGHT);
  check(`滚动到 ${target}:文件名与原顺序正确、缩略图已加载`, namesOk && sorted);
  check(`滚动到 ${target}:可视区完整覆盖、挂载与窗口区间精确一致且可读地址 <= 40`,
    exactRange && visibleCovered && withinOverscan && result.live <= 40,
    `live=${result.live} range=${JSON.stringify(result.range)} rows=${result.rows.length}`);
}

console.log('3) 旧预览地址滚出窗口后失效');
const revoked = await evalJs(`(async () => {
  const scroller = document.querySelector('#attachments');
  scroller.scrollTop = 0;
  await new Promise(r => setTimeout(r, 50));
  const earlyUrls = [...scroller.querySelectorAll('.row img')].map(i => i.src);
  scroller.scrollTop = 7680 - 430;
  await new Promise(r => setTimeout(r, 80));
  const later = new Set([...scroller.querySelectorAll('.row img')].map(i => i.src));
  const gone = earlyUrls.filter(u => !later.has(u));
  const results = await Promise.all(gone.map(u => window.__urlAlive(u)));
  return { gone: gone.length, allDead: results.every(alive => !alive),
    live: __bag.liveUrlCount(), revoked: __bag.revokedCount() };
})()`);
check('滚出窗口的旧地址全部 revoke 且不可读', revoked.allDead && revoked.gone > 0,
  JSON.stringify(revoked));
check('滚动全程可读地址 <= 40', revoked.live <= 40);

console.log('4) 删除 + 2 秒内撤销:恢复原位置原图');
const undoResult = await evalJs(`(async () => {
  const scroller = document.querySelector('#attachments');
  scroller.scrollTop = 1200;
  await new Promise(r => setTimeout(r, 60));
  const before = [...scroller.querySelectorAll('.row')]
    .find(r => r.style.transform.includes('translateY(1280px)'));
  const expectedName = before.querySelector('.name').textContent;
  const expectedId = Number(before.dataset.id);
  const oldUrl = before.querySelector('img').src;
  before.querySelector('button').click();
  await new Promise(r => setTimeout(r, 30));
  const afterDelete = {
    count: __bag.itemCount(), pending: __bag.hasPending(),
    displaced: [...scroller.querySelectorAll('.row')]
      .find(r => r.style.transform.includes('translateY(1280px)'))
      ?.querySelector('.name').textContent,
    oldUrlDead: !(await window.__urlAlive(oldUrl)),
  };
  document.querySelector('#undo').click();
  await new Promise(r => setTimeout(r, 30));
  const restored = [...scroller.querySelectorAll('.row')]
    .find(r => r.style.transform.includes('translateY(1280px)'));
  const newUrl = restored?.querySelector('img').src;
  return {
    expectedName, expectedId, afterDelete,
    restoredName: restored?.querySelector('.name').textContent,
    restoredId: restored ? Number(restored.dataset.id) : null,
    newUrlReadable: await window.__urlAlive(newUrl),
    urlRecreated: newUrl !== oldUrl,
    countBack: __bag.itemCount(), pendingGone: !__bag.hasPending(),
  };
})()`);
check('删除后数量变为 119 且存在待撤销', undoResult.afterDelete.count === 119
  && undoResult.afterDelete.pending);
check('删除后后续行顶上,顺序保持', undoResult.afterDelete.displaced === 'A-021.svg',
  JSON.stringify(undoResult.afterDelete));
check('删除后原预览地址立即失效', undoResult.afterDelete.oldUrlDead);
check('撤销后数量恢复 120', undoResult.countBack === 120);
check('撤销恢复原位置与原文件名', undoResult.restoredName === undoResult.expectedName,
  JSON.stringify(undoResult));
check('撤销恢复的是原图(同一 item/File,id 不变)',
  undoResult.restoredId === undoResult.expectedId, JSON.stringify(undoResult));
check('撤销后用新地址重新预览且可读', undoResult.urlRecreated && undoResult.newUrlReadable,
  JSON.stringify(undoResult));
check('撤销后待清除状态清空', undoResult.pendingGone);

console.log('4b) 虚拟滚动行复用:删除按钮不使用过期索引,始终删中目标行');
const staleIndex = await evalJs(`(async () => {
  const scroller = document.querySelector('#attachments');
  // 先删顶部第一张,后续行索引整体前移一位
  scroller.scrollTop = 0;
  await new Promise(r => setTimeout(r, 60));
  const firstName = scroller.querySelector('.row .name').textContent;
  scroller.querySelector('.row button').click();
  document.querySelector('#undo').click(); // 立即撤销恢复,数据回到 120
  await new Promise(r => setTimeout(r, 40));
  // 滚动到底再滚回中段,强制行卸载并以新数据重新挂载
  scroller.scrollTop = 7680 - 430;
  await new Promise(r => setTimeout(r, 60));
  scroller.scrollTop = 1200;
  await new Promise(r => setTimeout(r, 60));
  // 点击当前位于 translateY(1280px) 的行的删除按钮
  const target = [...scroller.querySelectorAll('.row')]
    .find(r => r.style.transform.includes('translateY(1280px)'));
  const expectedName = target.querySelector('.name').textContent;
  target.querySelector('button').click();
  await new Promise(r => setTimeout(r, 40));
  const gone = !currentNames().includes(expectedName);
  // 撤销恢复
  document.querySelector('#undo').click();
  await new Promise(r => setTimeout(r, 40));
  function currentNames() {
    return __bag.itemCount() >= 0
      ? [...scroller.querySelectorAll('.row .name')].map(n => n.textContent)
      : [];
  }
  return { firstName, expectedName, gone, count: __bag.itemCount() };
})()`);
check('行复用后删除的是按钮所在行的目标文件', staleIndex.gone, JSON.stringify(staleIndex));
check('场景结束后数据恢复 120 张', staleIndex.count === 120, JSON.stringify(staleIndex));

console.log('5) 超过 2 秒撤销窗口:旧地址失效,撤销按钮禁用');
const expired = await evalJs(`(async () => {
  const scroller = document.querySelector('#attachments');
  scroller.scrollTop = 0;
  await new Promise(r => setTimeout(r, 50));
  const victim = scroller.querySelector('.row img').src;
  scroller.querySelector('.row button').click();
  const undoEnabledAtStart = document.querySelector('#undo').disabled === false;
  await new Promise(r => setTimeout(r, 2150));
  const undoDisabledAfter = document.querySelector('#undo').disabled === true;
  const alive = await window.__urlAlive(victim);
  return { undoEnabledAtStart, undoDisabledAfter, alive, live: __bag.liveUrlCount() };
})()`);
check('删除后撤销按钮立即可用', expired.undoEnabledAtStart);
check('超过 2 秒后撤销按钮禁用', expired.undoDisabledAfter);
check('超窗旧预览地址不可读', !expired.alive);
check('超窗后可读地址仍 <= 40', expired.live <= 40);

console.log('6) 批次隔离:同名图、撤销只作用于当前批');
const batchResult = await evalJs(`(async () => {
  // B 批也加入 120 张,且与 A 批同名(上一步 A 批永久删除过一张,现 119 张)
  const batchSel = document.querySelector('#batch');
  batchSel.value = 'B';
  batchSel.dispatchEvent(new Event('change'));
  await window.__makeBatch('A'); // 故意同名前缀
  const bCount = __bag.itemCount();
  const liveAfterSwitch = __bag.liveUrlCount();
  document.querySelector('#attachments').querySelector('.row button').click();
  const bPending = __bag.hasPending();
  const undoEnabledOnB = document.querySelector('#undo').disabled === false;
  // 切回 A:撤销按钮应禁用,A 批数据完好
  batchSel.value = 'A';
  batchSel.dispatchEvent(new Event('change'));
  await new Promise(r => setTimeout(r, 50));
  const aState = { count: __bag.itemCount(), pending: __bag.hasPending(),
    undoDisabled: document.querySelector('#undo').disabled === true,
    firstName: document.querySelector('.row .name').textContent };
  document.querySelector('#undo').click(); // A 无 pending,点击无效果
  const aAfterUndoClick = __bag.itemCount();
  // 回 B 批仍可撤销(2 秒窗口内),恢复 B 的图
  batchSel.value = 'B';
  batchSel.dispatchEvent(new Event('change'));
  const bStillPending = __bag.hasPending();
  if (bStillPending) document.querySelector('#undo').click();
  await new Promise(r => setTimeout(r, 30));
  return { bCount, liveAfterSwitch, bPending, undoEnabledOnB, aState,
    aAfterUndoClick, bStillPending, bRestored: __bag.itemCount() };
})()`);
check('切批后 B 批独立持有 120 张', batchResult.bCount === 120);
check('切批时旧批地址全部释放,当前可读 <= 40', batchResult.liveAfterSwitch <= 40);
check('B 批删除产生 B 的待撤销且按钮可用',
  batchResult.bPending && batchResult.undoEnabledOnB);
check('A 批无待撤销、按钮禁用、119 张数据未受波及',
  batchResult.aState.count === 119 && batchResult.aState.pending === false
  && batchResult.aState.undoDisabled, JSON.stringify(batchResult.aState));
check('A 批点撤销不影响 A 数据', batchResult.aAfterUndoClick === 119);
check('回 B 批撤销仍生效并恢复 120 张',
  batchResult.bStillPending && batchResult.bRestored === 120,
  JSON.stringify(batchResult));

console.log('7) 关闭/重开附件袋:不持有地址,回来仍可看保留的图');
const bagResult = await evalJs(`(async () => {
  const batchSel = document.querySelector('#batch');
  batchSel.value = 'A';
  batchSel.dispatchEvent(new Event('change'));
  await new Promise(r => setTimeout(r, 50));
  const before = [...document.querySelectorAll('.row .name')].slice(0, 3)
    .map(n => n.textContent);
  document.querySelector('#close').click();
  const closed = { hidden: document.querySelector('#attachments').hidden,
    live: __bag.liveUrlCount(), mounted: __bag.mountedCount() };
  document.querySelector('#close').click();
  await new Promise(r => setTimeout(r, 60));
  const reopenedNames = [...document.querySelectorAll('.row .name')].slice(0, 3)
    .map(n => n.textContent);
  const imgsOk = [...document.querySelectorAll('.row img')]
    .every(i => i.src.startsWith('blob:') && i.complete);
  return { closed, reopenedNames, before, imgsOk, live: __bag.liveUrlCount() };
})()`);
check('关闭后无挂载行、可读地址为 0',
  bagResult.closed.hidden && bagResult.closed.live === 0 && bagResult.closed.mounted === 0,
  JSON.stringify(bagResult.closed));
check('重开后保留的图仍可看且文件名一致',
  bagResult.imgsOk && JSON.stringify(bagResult.reopenedNames) === JSON.stringify(bagResult.before),
  JSON.stringify(bagResult));
check('重开后可读地址 <= 40', bagResult.live <= 40);

console.log('8) 压力:快速来回切批 + 同批连续删除,无泄漏且数据正确');
const stress = await evalJs(`(async () => {
  const batchSel = document.querySelector('#batch');
  const scroller = document.querySelector('#attachments');
  // 快速来回切批 10 轮
  for (let i = 0; i < 10; i += 1) {
    batchSel.value = i % 2 === 0 ? 'B' : 'A';
    batchSel.dispatchEvent(new Event('change'));
    scroller.scrollTop = 2000;
    scroller.dispatchEvent(new Event('scroll'));
    await new Promise(r => setTimeout(r, 5));
  }
  await new Promise(r => setTimeout(r, 50));
  // 回到 A 批连续删除 3 张(每次都终结上一个 pending)
  batchSel.value = 'A';
  batchSel.dispatchEvent(new Event('change'));
  await new Promise(r => setTimeout(r, 30));
  const aBefore = __bag.itemCount(); // 119
  for (let i = 0; i < 3; i += 1) scroller.querySelector('.row button').click();
  const aAfterThree = __bag.itemCount();
  // 最后一次仍可撤销,撤销后回到 118(只恢复最后一张,前两张已终结)
  document.querySelector('#undo').click();
  await new Promise(r => setTimeout(r, 30));
  const aAfterUndo = __bag.itemCount();
  return {
    aBefore, aAfterThree, aAfterUndo,
    live: __bag.liveUrlCount(), peak: __bag.liveUrlPeak(),
    balance: __bag.createdCount() - __bag.revokedCount(),
    bUntouched: (() => {
      batchSel.value = 'B';
      batchSel.dispatchEvent(new Event('change'));
      return __bag.itemCount();
    })(),
  };
})()`);
check('快速切批 10 轮峰值仍 <= 40', stress.peak <= 40, JSON.stringify(stress));
check('连续删除 3 张后数量正确(119-3=116)', stress.aAfterThree === stress.aBefore - 3,
  JSON.stringify(stress));
check('只撤销最后一次删除(恢复为 117)', stress.aAfterUndo === stress.aBefore - 2,
  JSON.stringify(stress));
check('B 批数据未被 A 批操作波及(仍 120)', stress.bUntouched === 120, JSON.stringify(stress));
check('创建/释放仍平衡且当前可读 <= 40', stress.balance === stress.live && stress.live <= 40,
  JSON.stringify(stress));

console.log('9) 全程峰值与泄漏统计');
const finalLive = await evalJs('__bag.liveUrlCount()');
const stats = await evalJs(`({
  peak: __bag.liveUrlPeak(), created: __bag.createdCount(), revoked: __bag.revokedCount(),
})`);
check('历史峰值可读地址 <= 40', stats.peak <= 40, JSON.stringify(stats));
check('创建/释放成对:created - revoked == 当前 live',
  stats.created - stats.revoked === finalLive, JSON.stringify({ ...stats, finalLive }));

console.log(`\n结果: ${passed} 通过, ${failures.length} 失败`);
ws.close();
chrome.kill();
await once(chrome, 'exit');
await new Promise(r => setTimeout(r, 300));
await rm(profile, { recursive: true, force: true });
process.exit(failures.length ? 1 : 0);
