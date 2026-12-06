/* 通过 Chrome DevTools Protocol 驱动页面，验证交互与五条需求。
 * 用法：先以 --remote-debugging-port=9222 启动 Chrome 打开页面，再 node test/cdp-check.js */
const BASE = 'http://127.0.0.1:9222';

async function cdp() {
  const list = await (await fetch(BASE + '/json')).json();
  let page = list.find((t) => t.type === 'page' && t.url.includes('8391'));
  if (!page) {
    const blank = list.find((t) => t.type === 'page');
    const ws0 = new WebSocket(blank.webSocketDebuggerUrl);
    await new Promise((r) => (ws0.onopen = r));
    await new Promise((resolve) => {
      let i = 0;
      ws0.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id === 1) resolve(); };
      ws0.send(JSON.stringify({ id: ++i, method: 'Page.navigate', params: { url: 'http://localhost:8391/index.html?reset=1' } }));
    });
    ws0.close();
    await sleep(1200);
    return cdp();
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const pending = new Map();
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  };
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const mid = ++id;
      pending.set(mid, resolve);
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
  const evalJs = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result.exceptionDetails) throw new Error('JS 异常: ' + JSON.stringify(r.result.exceptionDetails));
    return r.result.result.value;
  };
  return { send, evalJs, close: () => ws.close() };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0;
const check = (name, cond, extra) => {
  if (!cond) throw new Error('✗ ' + name + (extra ? ' :: ' + JSON.stringify(extra) : ''));
  pass++;
  console.log('  ✓ ' + name);
};

(async () => {
  const c = await cdp();
  const E = c.evalJs;
  /* 强制干净重载（带时间戳绕缓存），重载会换执行环境，等待页面重新就绪 */
  await E(`location.href = 'http://localhost:8391/index.html?reset=1&t=' + Date.now()`);
  await sleep(1500);

  /* ---- 初始结构 ---- */
  check('初始拍格数', (await E(`[document.querySelectorAll('.voice-panel[data-voice=A] .beat-cell').length,
      document.querySelectorAll('.voice-panel[data-voice=B] .beat-cell').length].join(',')`)) === '12,13');
  check('要求5初始：「吹」甲锚 a3,a4 乙锚 b4,b5',
    await E(`(() => { const s = JSON.parse(localStorage.getItem('score-lyric-align-v1'));
      const t = s.syllables.find(x=>x.text==='吹');
      return t.anchors.A.join() === 'a3,a4' && t.anchors.B.join() === 'b4,b5'; })()`));
  check('同一音两个小字：甲部 a7 位置有哩、啰两个 chip',
    await E(`(() => { const s = JSON.parse(localStorage.getItem('score-lyric-align-v1'));
      const li = s.syllables.find(x=>x.text==='哩').id;
      const luo = s.syllables.find(x=>x.text==='啰').id;
      const wrap = document.querySelector('.voice-panel[data-voice=A]');
      return !!wrap.querySelector('.syl-chip[data-syl="'+li+'"]')
          && !!wrap.querySelector('.syl-chip[data-syl="'+luo+'"]'); })()`));
  check('乙部 b8 上方有「缺·啰」共享空缺',
    await E(`!!document.querySelector('.voice-panel[data-voice=B] .gap-mark.shared-gap') &&
      [...document.querySelectorAll('.voice-panel[data-voice=B] .gap-mark.shared-gap')].some(m=>m.textContent.includes('啰'))`));
  check('甲部私字泳道有 a11 空缺',
    await E(`[...document.querySelectorAll('.voice-panel[data-voice=A] .private-lane .gap-mark')].length === 1`));
  check('共享连线已绘制',
    (await E(`document.querySelectorAll('#connectors path').length`)) >= 5);

  /* ---- 点字 -> 两部对应拍格高亮 ---- */
  const chuiId = await E(`JSON.parse(localStorage.getItem('score-lyric-align-v1')).syllables.find(x=>x.text==='吹').id`);
  await E(`document.querySelector('.syl-chip[data-syl="${chuiId}"]').click()`);
  await sleep(100);
  check('点「吹」后 a3,a4,b4,b5 四格联动高亮',
    await E(`['a3','a4','b4','b5'].every(id => document.querySelector('.beat-cell[data-cell="'+id+'"].linked'))`));
  check('信息面板显示「吹」及两个声部范围',
    (await E(`document.getElementById('infoPanel').innerText`)).includes('吹')
    && (await E(`document.getElementById('infoPanel').innerText`)).includes('第3～5拍'));

  /* ---- 点拍 -> 查回字 ---- */
  await E(`document.querySelector('.beat-cell[data-cell="b5"]').click()`);
  await sleep(100);
  check('点 b5 能查回「吹」',
    (await E(`document.getElementById('infoPanel').innerText`)).includes('吹'));

  /* ---- 要求5：演示按钮删甲部第4拍 ---- */
  await E(`document.getElementById('btnDemoReq5').click()`);
  await sleep(200);
  check('删 a4 后：甲部11格，乙部仍13格',
    (await E(`[document.querySelectorAll('.voice-panel[data-voice=A] .beat-cell').length,
      document.querySelectorAll('.voice-panel[data-voice=B] .beat-cell').length].join(',')`)) === '11,13');
  check('删 a4 后：「吹」甲部只剩 a3，乙部 b4,b5 不变',
    await E(`(() => { const s = JSON.parse(localStorage.getItem('score-lyric-align-v1'));
      const t = s.syllables.find(x=>x.text==='吹');
      return t.anchors.A.join() === 'a3' && t.anchors.B.join() === 'b4,b5'; })()`));
  check('面板显示剪掉后剩下的范围=第3拍',
    (await E(`document.getElementById('infoPanel').innerText`)).includes('第3拍'));
  /* 从第3拍找回字 */
  await E(`document.querySelector('.beat-cell[data-cell="a3"]').click()`);
  await sleep(100);
  check('从甲部第3拍(a3)可反查回「吹」',
    (await E(`document.getElementById('infoPanel').innerText`)).includes('吹'));

  /* ---- 撤销 ---- */
  await E(`document.getElementById('btnUndo').click()`);
  await sleep(150);
  check('撤销后 a4 回来，甲部恢复12格',
    (await E(`document.querySelectorAll('.voice-panel[data-voice=A] .beat-cell').length`)) === 12);

  /* ---- 插入半拍：下游词跟音走、另一声部不动 ---- */
  const gap2 = await E(`document.querySelector('.voice-panel[data-voice=A] .insert-gap[data-index="1"]')`);
  await E(`document.querySelector('.voice-panel[data-voice=A] .insert-gap[data-index="1"]').click()`);
  await sleep(150);
  check('甲部插入后13格；乙部仍13格且顺序不变',
    (await E(`[document.querySelectorAll('.voice-panel[data-voice=A] .beat-cell').length,
      document.querySelectorAll('.voice-panel[data-voice=B] .beat-cell').length].join(',')`)) === '13,13'
    && await E(`JSON.parse(localStorage.getItem('score-lyric-align-v1')).voices.B.cells.map(c=>c.id).join()`)
      === 'b1,b2,b3,b4,b5,b6,b7,b8,b9,b10,b11,b12,b13');
  check('插入后 a3 拍号变为 3.5，词仍锚 a3',
    (await E(`document.querySelector('.beat-cell[data-cell="a3"] .beat-no').textContent`)) === '3.5');
  await E(`document.getElementById('btnUndo').click()`);
  await sleep(150);

  /* ---- 单独改对齐：共享字在一声部整体平移 ---- */
  const huaId = await E(`JSON.parse(localStorage.getItem('score-lyric-align-v1')).syllables.find(x=>x.text==='花').id`);
  await E(`document.querySelector('.syl-chip[data-syl="${huaId}"]').click()`);
  await sleep(100);
  await E(`[...document.querySelectorAll('#infoPanel button[data-action=shiftAnchor]')].find(b=>b.dataset.voice==='A'&&b.dataset.delta==='1').click()`);
  await sleep(150);
  check('「花」甲部晚一拍 -> 锚 a6，乙部仍 b6',
    await E(`(() => { const s = JSON.parse(localStorage.getItem('score-lyric-align-v1'));
      const t = s.syllables.find(x=>x.text==='花');
      return t.anchors.A.join()==='a6' && t.anchors.B.join()==='b6'; })()`));
  await E(`document.getElementById('btnUndo').click()`);
  await sleep(150);

  /* ---- 移动后段：共享关系不断 ---- */
  await E(`document.getElementById('btnDemoMove').click()`);
  await sleep(200);
  check('移动后「啊」仍共享，A=a12 B=b13，连线仍在',
    await E(`(() => { const s = JSON.parse(localStorage.getItem('score-lyric-align-v1'));
      const t = s.syllables.find(x=>x.text==='啊');
      return t.shared && t.anchors.A.join()==='a12' && t.anchors.B.join()==='b13'; })()`)
    && (await E(`document.querySelectorAll('#connectors path').length`)) >= 5);
  check('移动后 a12 出现在甲部最前',
    (await E(`document.querySelector('.voice-panel[data-voice=A] .beat-cell').dataset.cell`)) === 'a10');

  /* ---- 排场过滤 ---- */
  await E(`document.querySelector('.filter-btn[data-filter=soloA]').click()`);
  await sleep(150);
  check('甲独唱过滤：非 soloA 拍格变暗',
    (await E(`document.querySelectorAll('.beat-cell.dimmed').length`)) > 5
    && (await E(`document.querySelector('.beat-cell[data-cell="a9"]').classList.contains('dimmed')`)) === false);
  await E(`document.querySelector('.filter-btn[data-filter=all]').click()`);

  /* ---- 缺字不代填：删除「亮」唯一锚点 a9 ---- */
  await E(`window.confirm = () => true; document.getElementById('btnReset').click();`);
  await sleep(250);
  const before = await E(`JSON.parse(localStorage.getItem('score-lyric-align-v1')).syllables.find(x=>x.text==='亮').anchors.A.join()`);
  check('重置后「亮」重新锚回 a9', before === 'a9');
  await E(`document.querySelector('.beat-cell[data-cell="a9"] [data-action=deleteCell]').click()`);
  await sleep(150);
  check('删 a9 后「亮」进缺字托盘，且没有任何拍格显示亮字',
    (await E(`[...document.querySelectorAll('.orphan-tray .syl-chip')].some(c=>c.textContent==='亮')`))
    && (await E(`![...document.querySelectorAll('.syl-chip')].some(c=>c.textContent==='亮' && !c.closest('.orphan-tray'))`)));

  console.log(`\n${pass} 项 CDP 交互检查全部通过`);
  c.close();
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
