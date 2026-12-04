// 零依赖 CDP 冒烟测试：加载页面后在真实浏览器里走一遍核心交互。
// 运行：node scripts/smoke.mjs
const list = await (await fetch('http://localhost:9222/json/new?about:blank', { method: 'PUT' })).json();
const ws = new WebSocket(list.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const mid = ++id;
    pending.set(mid, resolve);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
const results = [];
const check = (name, cond, detail = '') => {
  results.push({ name, ok: !!cond, detail });
  console.log(`${cond ? '✔' : '✖'} ${name}${detail ? ` — ${detail}` : ''}`);
};

await new Promise((r) => (ws.onopen = r));
ws.onmessage = (e) => {
  const msg = JSON.parse(e.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg.result);
    pending.delete(msg.id);
  }
};

await send('Page.enable');
await send('Runtime.enable');
await send('Page.navigate', { url: 'http://localhost:5173/' });
await new Promise((r) => setTimeout(r, 1500));

const evalJs = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text));
  return r.result.value;
};

// 1. 初始渲染：三行、谱例 1 的合拍事件数
const counts = await evalJs(`(() => ({
  lanes: document.querySelectorAll('.pg-lane').length,
  slots: document.querySelectorAll('.pg-slot').length,
  marks: document.querySelectorAll('.pg-slot.has-mark').length,
  strikes: document.querySelectorAll('.pg-strike-item').length,
  groups: document.querySelectorAll('.pg-group').length,
}))()`);
check('三行拍格渲染', counts.lanes === 3, `${counts.lanes} 行`);
check('格子已生成', counts.slots > 0, `${counts.slots} 格`);
check('记号已放置', counts.marks > 0, `${counts.marks} 个`);
check('合拍列表生成', counts.strikes === 14, `${counts.strikes} 个合拍事件`);

// 2. 单击格子放/收记号（找一个没记号的格；每次操作后 UI 整体重渲染，按 行+tick 重新查）
const picked = await evalJs(`(() => {
  const lane = document.querySelector('.pg-lane');
  const slot = [...lane.querySelectorAll('.pg-slot')].find((s) => !s.classList.contains('has-mark'));
  slot.click();
  return { row: slot.dataset.row, tick: slot.dataset.tick };
})()`);
const after = await evalJs(`!!document.querySelector('.pg-slot[data-row="${picked.row}"][data-tick="${picked.tick}"]').classList.contains('has-mark')`);
check('点击空格放置记号', after === true, `row=${picked.row} tick=${picked.tick}`);
// 再点一次收回（选择器必须同时限定行，同 tick 在三行都可能有格）
const slotSel = `.pg-lane:nth-child(${Number(picked.row) + 2}) .pg-slot[data-tick="${picked.tick}"]`;
await evalJs(`document.querySelector('${slotSel}').click()`);
const after2 = await evalJs(`!document.querySelector('${slotSel}').classList.contains('has-mark')`);
check('再点一次收回记号', after2 === true);

// 3. 撤销可用
const undoEnabled = await evalJs(`!document.querySelector('[data-undo]').disabled`);
check('撤销按钮已启用', undoEnabled === true);

// 4. 重分格：打开第 1 行第 1 个分组头 -> 选五等分 -> 贴到新格
await evalJs(`document.querySelector('.pg-lane .pg-group-head').click()`);
const popBtns1 = await evalJs(`document.querySelectorAll('.pg-popover .pg-pop-btn').length`);
check('分法弹层打开', popBtns1 === 5, `${popBtns1} 个分法选项`);
await evalJs(`[...document.querySelectorAll('.pg-popover .pg-pop-btn')].find((b) => b.textContent.includes('五等分')).click()`);
const modeBtns = await evalJs(`document.querySelectorAll('.pg-popover .pg-pop-btn').length`);
check('弹出保留/贴附二选一', modeBtns === 2);
await evalJs(`[...document.querySelectorAll('.pg-popover .pg-pop-btn')].find((b) => b.textContent.includes('贴到新格')).click()`);
await new Promise((r) => setTimeout(r, 200));
const firstGroupCells = await evalJs(`document.querySelector('.pg-lane .pg-group .pg-cells').children.length`);
check('第一拍已变成五等分', firstGroupCells === 5);

// 5. 堆叠徽标（若有）可打开退回弹层
const badgeCount = await evalJs(`document.querySelectorAll('.pg-stack-badge').length`);
if (badgeCount > 0) {
  await evalJs(`document.querySelector('.pg-stack-badge').closest('.pg-slot').click()`);
  const revertBtns = await evalJs(`document.querySelectorAll('.pg-popover .pg-pop-btn').length`);
  check('堆叠退回弹层列出原始位置', revertBtns >= 1, `${revertBtns} 个退回选项`);
  await evalJs(`document.body.click()`);
} else {
  check('该谱例此操作未产生堆叠（可选路径）', true);
}

// 6. 切到谱例 2：跨拍三等分存在，且 tick=120 三行合并只出现一次
await evalJs(`(() => {
  const sel = document.querySelector('[data-preset]');
  sel.value = 'cross';
  sel.dispatchEvent(new Event('change'));
  return true;
})()`);
await new Promise((r) => setTimeout(r, 300));
const crossInfo = await evalJs(`(() => ({
  span2: document.querySelectorAll('.pg-group-span2').length,
  strike120: [...document.querySelectorAll('.pg-strike-item')].filter((i) => i.textContent.includes('tick=120')).length,
  rowsAt120: (() => {
    const item = [...document.querySelectorAll('.pg-strike-item')].find((i) => i.textContent.includes('tick=120'));
    return item ? item.querySelectorAll('.pg-strike-dot').length : 0;
  })(),
}))()`);
check('谱例2含跨两拍三等分组', crossInfo.span2 >= 1, `${crossInfo.span2} 个`);
check('tick=120 只报一回', crossInfo.strike120 === 1);
check('该回由三行同时敲', crossInfo.rowsAt120 === 3);

// 7. 重复小节：拍号块数量 +1
const meterBefore = await evalJs(`document.querySelectorAll('.pg-meter').length`);
await evalJs(`document.querySelector('.pg-mini-btn').click()`);
const meterAfter = await evalJs(`document.querySelectorAll('.pg-meter').length`);
check('重复小节后小节数 +1', meterAfter === meterBefore + 1);

// 8. 复制拍位（clipboard 在 headless 下可能拒绝，校验文本生成逻辑即可）
const copyText = await evalJs(`(async () => {
  // 直接走模型层不可达，这里验证按钮存在且点击不抛错
  const btn = [...document.querySelectorAll('.pg-mini-btn')].find((b) => b.textContent.includes('复制拍位'));
  btn.click();
  await new Promise((r) => setTimeout(r, 100));
  return !!document.querySelector('.pg-toast');
})()`);
check('复制拍位按钮可用并出提示', copyText === true);

// 9. 播放按钮切换文案（音频在 headless 无声卡下不报错即可）
await evalJs(`document.querySelector('[data-play]').click()`);
await new Promise((r) => setTimeout(r, 300));
const playingLabel = await evalJs(`document.querySelector('[data-play]').textContent`);
check('点击播放进入播放态', playingLabel.includes('暂停'));
await evalJs(`document.querySelector('[data-play]').click()`);

// 10. 单击跳转模式不改变记号数
const marksNow = await evalJs(`document.querySelectorAll('.pg-slot.has-mark').length`);
await evalJs(`document.querySelector('[data-seek-mode]').click()`);
await evalJs(`document.querySelector('.pg-lane .pg-slot').click()`);
const marksAfterSeek = await evalJs(`document.querySelectorAll('.pg-slot.has-mark').length`);
check('跳转模式点击不增减记号', marksNow === marksAfterSeek, `${marksNow} -> ${marksAfterSeek}`);

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
ws.close();
process.exit(failed.length ? 1 : 0);
