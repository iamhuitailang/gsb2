/* eslint-disable no-console */
/**
 * 零依赖浏览器交互验证：通过 Chrome DevTools Protocol 驱动本机 Chrome headless。
 * 不安装任何 npm 包，只用 Node 24 内置的 fetch / WebSocket。
 * 运行：node scripts/e2e-check.mjs
 */
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const URL = 'http://127.0.0.1:5173/';
const PORT = 9222;

const proc = spawn(
  CHROME,
  [
    '--headless',
    '--disable-gpu',
    '--no-sandbox',
    `--remote-debugging-port=${PORT}`,
    '--window-size=1400,1000',
    'about:blank',
  ],
  { stdio: ['ignore', 'pipe', 'ignore'] },
);

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

try {
  // 1. 发现调试目标
  let target;
  for (let i = 0; i < 30; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      target = list.find((t) => t.type === 'page');
      if (target) break;
    } catch {
      /* 等 Chrome 起来 */
    }
    await sleep(200);
  }
  if (!target) throw new Error('找不到 CDP page 目标');

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  let msgId = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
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

  await send('Page.enable');
  await send('Runtime.enable');
  const pageErrors = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method === 'Runtime.exceptionThrown') {
      pageErrors.push(msg.params.exceptionDetails.text);
    }
  });

  await send('Page.navigate', { url: URL });
  await sleep(1500);

  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description ?? ''));
    return r.result.value;
  };

  // CDP 鼠标事件用视口坐标，而几何拾取用 SVG 局部坐标，需叠加 SVG 的页面偏移
  const svgRect = await evalJs(`(() => { const r = document.getElementById('board').getBoundingClientRect(); return {x:r.x, y:r.y}; })()`);
  const toViewport = (p) => ({ x: p.x + svgRect.x, y: p.y + svgRect.y });
  async function clickAt(svgPoint) {
    const p = toViewport(svgPoint);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    await sleep(200);
  }

  // —— 用例 1：初始渲染三块图、12 个标记 ——
  const tileCount = await evalJs(`document.querySelectorAll('[data-tile]').length`);
  check('初始渲染三块格图', tileCount === 3, `实际 ${tileCount}`);
  const markerCount = await evalJs(`document.querySelectorAll('[data-marker]').length`);
  check('初始渲染 12 个标记', markerCount === 12, `实际 ${markerCount}`);

  // —— 用例 2：重合区域点击返回两条来源 ——
  // A(4,2) 格中心：A 原点 (48,96)，格宽 44 → SVG 坐标 (246,206)，该点也在 B 范围内
  await clickAt({ x: 246, y: 206 });
  const sourceCards = await evalJs(`document.querySelectorAll('#inspector .source-card').length`);
  check('重合区域一次点击两条来源', sourceCards === 2, `实际 ${sourceCards} 条`);
  const sourceIds = await evalJs(
    `[...document.querySelectorAll('#inspector .source-card header span:first-child')].map(e=>e.textContent).join('|')`,
  );
  check('两条来源分别是图 A 与图 B', sourceIds.includes('A') && sourceIds.includes('B'), sourceIds);
  const hasTransform = await evalJs(`document.getElementById('inspector').textContent.includes('当时旋转')`);
  check('来源带当时变换快照', hasTransform);

  // —— 用例 3：锁住上层 B 后仍能同时查看 A ——
  await evalJs(`[...document.querySelectorAll('.tile-card')][1].querySelectorAll('button')[5].click()`);
  await sleep(200);
  await clickAt({ x: 246, y: 206 });
  const lockedCards = await evalJs(`document.querySelectorAll('#inspector .source-card').length`);
  const lockedText = await evalJs(`document.getElementById('inspector').textContent`);
  check('锁住上层后下层来源仍可查', lockedCards === 2 && lockedText.includes('已锁'), `来源 ${lockedCards} 条`);

  // —— 用例 4：C 旋转 90° 后四角回溯 ——
  await evalJs(`[...document.querySelectorAll('#corner-test button')][0].click()`);
  await sleep(300);
  const cornerCodes = await evalJs(
    `[...document.querySelectorAll('#corner-test table tbody tr')].map(tr=>tr.cells[2].textContent).join(',')`,
  );
  const uniqueCorners = new Set(cornerCodes.split(','));
  check('旋转 90° 后四个屏幕角查回四个不同原角码', uniqueCorners.size === 4 && ['C-NW', 'C-NE', 'C-SE', 'C-SW'].every((c) => uniqueCorners.has(c)), cornerCodes);
  const cMeta = await evalJs(`[...document.querySelectorAll('.tile-card')][2].querySelector('.meta').textContent`);
  check('C 朝向记录为旋转 90°', cMeta.includes('旋转 90'));

  // —— 用例 5：交换图层顺序不改变源格屏幕位置 ——
  const traceBefore = await evalJs(`JSON.stringify(window.__checker.traceCell('A',2,3).screen)`);
  await evalJs(`[...document.querySelectorAll('.tile-card')][0].querySelectorAll('button')[3].click()`);
  await sleep(200);
  const traceAfter = await evalJs(`JSON.stringify(window.__checker.traceCell('A',2,3).screen)`);
  check('交换层级后 A 源格屏幕位置不变', traceBefore === traceAfter, `${traceBefore} vs ${traceAfter}`);
  const aMeta = await evalJs(`[...document.querySelectorAll('.tile-card')][0].querySelector('.meta').textContent`);
  check('交换层级不改变 A 的朝向', aMeta.includes('旋转 0') && aMeta.includes('翻面 否'));

  // —— 用例 6：跨边标记三种判定 + 依据落盘 ——
  await evalJs(`
    const ta = document.querySelectorAll('.seam-card textarea')[0];
    ta.value = '两侧半枚代码一致，墨色有色差但拼接边对齐';
    ta.dispatchEvent(new Event('input', {bubbles:true}));
    document.querySelectorAll('.seam-card')[0].querySelectorAll('.decision-row button')[0].click();
  `);
  await sleep(200);
  const decision1 = await evalJs(`document.querySelectorAll('.seam-card')[0].querySelector('.status-pill').textContent`);
  const evidence1 = await evalJs(`document.querySelectorAll('.seam-card')[0].querySelector('.evidence-out').textContent`);
  check('G1 可确认是一处', decision1 === '确认是一处', decision1);
  check('依据含源格坐标与人工原文', evidence1.includes('col=4,row=3') && evidence1.includes('拼接边对齐'));

  await evalJs(`document.querySelectorAll('.seam-card')[1].querySelectorAll('.decision-row button')[2].click()`);
  await sleep(200);
  const decision2 = await evalJs(`document.querySelectorAll('.seam-card')[1].querySelector('.status-pill').textContent`);
  check('G2 可标成缺半', decision2 === '标成缺半', decision2);

  // —— 用例 7：报告导出内容 ——
  const report = JSON.parse(await evalJs(`
    new Promise(resolve => {
      const orig = URL.createObjectURL;
      URL.createObjectURL = (blob) => { blob.text().then(resolve); return 'blob:x'; };
      document.getElementById('btn-report').click();
      URL.createObjectURL = orig;
    })
  `));
  check('报告含三张图与全部标记', report.tiles.length === 3 && report.markers.length === 12);
  check('报告带出判定结论与依据', report.seamReview[0].decision === 'same' && report.seamReview[0].evidence.includes('X-90AE'));
  check('报告只含源格坐标无屏幕坐标', JSON.stringify(report).includes('sources') && !/screen/i.test(JSON.stringify(report)));

  // —— 用例 8：地面型标记旋转后字形补偿 ——
  // 把 A 旋转 90°，地面标记 M-A2 的 data-ground-comp 应为 270
  await evalJs(`[...document.querySelectorAll('.tile-card')][0].querySelectorAll('button')[0].click()`);
  await sleep(300);
  const comp = await evalJs(`document.querySelector('[data-marker="M-A2"]').getAttribute('data-ground-comp')`);
  check('地面型标记随图旋转后字形补偿为 270°', comp === '270', `实际 ${comp}`);
  const paperRot = await evalJs(`document.querySelector('[data-marker="M-A1"] g').getAttribute('transform')`);
  check('纸张型标记内部刻度随图旋转 90°', paperRot.includes('rotate(90)'), paperRot);

  // —— 用例 9：显示样式切换不改变标记锚点 ——
  const anchorBefore = await evalJs(`document.querySelector('[data-marker="M-B1"]').getAttribute('transform')`);
  await evalJs(`
    const sel = document.getElementById('global-style');
    sel.value = 'glyph';
    sel.dispatchEvent(new Event('change', {bubbles:true}));
  `);
  await sleep(200);
  const anchorAfter = await evalJs(`document.querySelector('[data-marker="M-B1"]').getAttribute('transform')`);
  check('切换显示样式后标记锚点坐标不变', anchorBefore === anchorAfter, `${anchorBefore} vs ${anchorAfter}`);

  check('全程无未捕获页面异常', pageErrors.length === 0, pageErrors.join('; '));

  ws.close();
} catch (err) {
  check('脚本执行', false, String(err && err.message ? err.message : err));
} finally {
  proc.kill();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
process.exit(failed.length ? 1 : 0);
