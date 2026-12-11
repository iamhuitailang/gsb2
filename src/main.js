import { config } from './config.js';
import { button, node, report, stage } from './ui.js';

const SAMPLE_MS = 85; // 每帧 85 毫秒，约 11.8 帧/秒，落在 10–14 帧每秒
const sections = [];
const draws = [0, 0];
const indices = [0, 0];
const muted = [0, 0]; // 各档定格期间累计的静音样点数
const pictures = [];
for (let group = 0; group < 2; group++) {
  const holder = node('section', { class: 'sample', id: `group${group}` });
  holder.style.cssText = 'height:220px;position:relative';
  const canvas = node('canvas', { width: 480, height: 145, id: `canvas${group}` });
  canvas.style.cssText = 'width:min(100%,480px);background:#eef4f5';
  holder.append(canvas, node('p', { id: `caption${group}` }, `样图 ${group + 1}`));
  sections.push(holder); pictures.push(canvas); stage.append(holder);
}
if (config.index === 1) {
  sections[1].style.marginTop = '830px';
} else sections[1].hidden = true;
let active = 0;
let frozen = false;          // 当前活动档是否处于手工定格
const frozenGroups = [false, false]; // 每档各自的定格状态，切档后互不影响
let opened = true;
let focused = true;
// 被覆盖(hidden)或滚出视口都不算露出，露出状态由 IntersectionObserver 维护
const shown = sections.map(() => false);
function baseReady() {
  return opened && !frozen && focused && !document.hidden;
}
function groupName(group) { return group === 1 ? 'B' : 'A'; }

// 每组各自一条单一定时器接力：播放时不补帧、不堆叠定时器。
// 旧版用 setInterval 且每次“打开预览”再挂一条，连点后定时器越积越多，
// 节奏越开越快，手工定格后数字仍在偷偷走。现在开关都先清旧定时器，节奏恒定。
const loops = sections.map((section, group) => {
  let timer = 0;
  function playing() { return baseReady() && shown[group] && !sections[group].hidden; }
  function stop() { if (timer) { clearTimeout(timer); timer = 0; } }
  function schedule() { stop(); if (playing()) timer = setTimeout(tick, SAMPLE_MS); }
  function tick() { timer = 0; if (!playing()) return; drawFrame(group); schedule(); }
  return { start: schedule, stop, playing };
});
// 定格档另走一条静音采样接力：只累计静音样点、刷新读数区分，
// 不动画面序号(indices)与绘制次数(draws)，所以定格期间画面完全静止。
const muteLoops = sections.map((section, group) => {
  let timer = 0;
  function muting() {
    return frozenGroups[group] && focused && !document.hidden &&
      shown[group] && !sections[group].hidden;
  }
  function stop() { if (timer) { clearTimeout(timer); timer = 0; } }
  function schedule() { stop(); if (muting()) timer = setTimeout(tick, SAMPLE_MS); }
  function tick() {
    timer = 0;
    if (!muting()) return;
    muted[group]++;
    reportState(`静音样点 ${muted[group]} · 定格在样点 ${indices[group]}`);
    schedule();
  }
  return { start: schedule, stop, muting };
});

// 一次正常绘制：推进画面序号并累加绘制次数。定格期间绝不调用，
// 保证“手工定格的1秒内读数与绘制次数都保持不变”。
function drawFrame(group) {
  const next = ++indices[group]; draws[group]++;
  renderCanvas(group, next, false);
  document.querySelector(`#caption${group}`).textContent = `样图 ${group + 1} · ${next}`;
  reportState(`当前 ${active + 1} · ${next}`);
}
// 定格/恢复时只重绘标记，不推进序号、不增加绘制次数，定格档画面原样保留。
function renderMuteMark(group, isMuted) {
  renderCanvas(group, indices[group], isMuted);
}
function renderCanvas(group, next, isMuted) {
  const ctx = pictures[group].getContext('2d');
  ctx.clearRect(0, 0, 480, 145);
  ctx.fillStyle = group ? '#13558d' : '#147363'; ctx.fillRect((next * 9) % 410, 20, 60, 80);
  ctx.fillStyle = '#14262c'; ctx.font = '18px sans-serif'; ctx.fillText(`样图 ${group + 1} · ${next}`, 12, 130);
  if (isMuted) {
    ctx.fillStyle = '#8a4b12'; ctx.font = 'bold 16px sans-serif';
    ctx.fillText('静音', 390, 130);
  }
}
function reportState(text) {
  report(text, {
    active, frame: indices[active],
    frame0: indices[0], frame1: indices[1],
    draw0: draws[0], draw1: draws[1],
    muted0: muted[0], muted1: muted[1], muted: muted[active],
    opened: Number(opened), frozen: Number(frozen), focused: Number(focused),
  });
}
function refresh() {
  for (const loop of loops) { if (loop.playing()) loop.start(); else loop.stop(); }
  for (const loop of muteLoops) { if (loop.muting()) loop.start(); else loop.stop(); }
}
function pause(note) {
  for (const loop of loops) loop.stop();
  for (const loop of muteLoops) loop.stop();
  reportState(note);
}

const observer = new IntersectionObserver(entries => {
  for (const entry of entries) {
    const group = sections.indexOf(entry.target);
    shown[group] = entry.isIntersecting && !sections[group].hidden;
  }
  refresh();
}, { threshold: 0 });
sections.forEach(section => observer.observe(section));
// 失焦或切到后台时画面不自行更新（静音采样也一并停掉），回到页面后按原节奏恢复
window.addEventListener('blur', () => { focused = false; pause('预览暂停'); });
window.addEventListener('focus', () => { focused = true; refresh(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) pause('预览暂停');
  else refresh();
});

// 档位校准图：两组校准资料各对应一个独立模块，只在点击按钮后才发起动态
// import。旧版在模块顶层就并发预取两组，冷开即产生两个资源请求；现在未打开
// 校准图时该资料零资源请求，且同一档再次查看不重复传输。
const calibration = node('aside', { id: 'inspection-panel', hidden: '' });
stage.append(calibration);
const referenceTasks = [null, null];
function loadReference(group) {
  if (!referenceTasks[group]) {
    referenceTasks[group] = import(`/reference/inspection-${groupName(group)}.mjs`);
  }
  return referenceTasks[group];
}
// 按实际选中档位渲染该档自己的校准读数；慢网下迟到的旧档回包不能覆盖新档。
async function inspect() {
  const selected = active;
  calibration.hidden = false;
  calibration.dataset.group = groupName(selected);
  calibration.replaceChildren(node('p', { id: 'calib-loading' }, '正在读取档位校准图…'));
  try {
    const source = await loadReference(selected);
    if (active !== selected) return; // 等待期间已换档，旧回包丢弃
    calibration.replaceChildren(
      node('h2', {}, `档位校准图 · ${source.group}`),
      node('p', { id: 'calib-reading', 'data-group': source.group },
        `${source.labels[0].key} · ${source.labels[0].reading}`),
    );
    calibration.dataset.group = source.group;
    calibration.hidden = false;
  } catch (error) {
    referenceTasks[selected] = null; // 允许下次点击重试
    if (active !== selected) return;
    calibration.replaceChildren(node('p', { id: 'calib-error' }, '档位校准图暂时无法读取，请稍后重试。'));
    calibration.hidden = false;
  }
}
button('inspection', '档位校准图', () => inspect());

button('run', '打开预览', () => {
  opened = true;
  frozen = false; frozenGroups[active] = false;
  sections[active].hidden = false;
  renderMuteMark(active, false); // 恢复后从最后一个有效样点续画，去掉静音标记
  refresh();
});
button('close', config.index === 3 ? '手工定格' : '盖上预览', () => {
  opened = false; frozen = config.index === 3;
  frozenGroups[active] = frozen;
  if (!frozen) sections[active].hidden = true;
  if (frozen) renderMuteMark(active, true); // 定格瞬间标记一次，不增加绘制次数
  if (frozen) {
    // 定格：停正常帧接力、启静音采样接力，画面序号与绘制次数从此冻结
    refresh();
    reportState(`手工定格 · 样点 ${indices[active]}`);
  } else {
    pause('预览暂停');
  }
});
button('change', '换到另一组', () => {
  // 先停掉全部接力定时器再切档；新档从自己的下一帧开始画，不会把另一档的
  // 帧画进来，也不会叠加定时器改变节奏。定格档的序号、数值与校准读数原样保留。
  for (const loop of loops) loop.stop();
  for (const loop of muteLoops) loop.stop();
  sections[active].hidden = true;
  active = 1 - active;
  sections[active].hidden = false;
  // 活动档是否仍在定格由该档自己的状态决定：定格档切回后依旧静止并续记静音，
  // 未定格档切过来则正常播放，两档状态互不污染。
  frozen = frozenGroups[active];
  opened = !frozen;
  document.body.dataset.group = groupName(active);
  document.dispatchEvent(new CustomEvent('paper:group-change'));
  // 校准区已打开时跟随显示新档自己的读数，绝不沿用上一档内容
  if (!calibration.hidden) inspect();
  renderMuteMark(active, frozen);
  refresh();
});
document.body.dataset.group = 'A';
report('待观察', {
  active, frame: 0, frame0: 0, frame1: 0, draw0: 0, draw1: 0,
  muted0: 0, muted1: 0, muted: 0, opened: 1, frozen: 0, focused: Number(focused),
});
refresh();
