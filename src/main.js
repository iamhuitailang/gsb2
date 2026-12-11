const screen = document.querySelector('#screen');
const ctx = screen.getContext('2d');
const subtitle = document.querySelector('#subtitle');
const seek = document.querySelector('#seek');
const toggle = document.querySelector('#toggle');
const cues = [[0, '卷片就绪'], [900, '进场静音'], [2400, '信号接通'], [3450, '演示结束']];
const END = 3900;

let playing = false;
let elapsed = 0;
let last = 0;
let frameId = 0;

// 同一时点属于从该点开始的那一句，900/2400 边界取新句
const captionAt = at => {
  let caption = cues[0][1];
  for (const [start, text] of cues) if (at >= start) caption = text;
  return caption;
};

const paint = at => {
  const caption = captionAt(at);
  ctx.fillStyle = '#192e28';
  ctx.fillRect(0, 0, screen.width, screen.height);
  ctx.fillStyle = '#e1f1df';
  ctx.font = '26px system-ui';
  ctx.fillText(caption, 18, 90);
  subtitle.dataset.time = at.toFixed(0);
  subtitle.textContent = caption;
};

// 只有播放中、预览可见且页面在前台时才推进画面
const shouldAnimate = () => playing && !document.hidden && !screen.hidden;

const stop = () => {
  if (frameId) cancelAnimationFrame(frameId);
  frameId = 0;
};

const animate = now => {
  frameId = 0;
  if (!shouldAnimate()) return;
  // last 为 0 表示刚从停顿恢复，不把停顿期间的时间计入播放时长
  const delta = last ? now - last : 0;
  last = now;
  elapsed = Math.min(END, elapsed + Math.max(0, delta));
  seek.value = String(elapsed);
  paint(elapsed);
  if (elapsed >= END) {
    setPlaying(false);
    return;
  }
  frameId = requestAnimationFrame(animate);
};

// 已有循环时直接复用，反复打开不会叠加出多条循环
const start = () => {
  if (frameId || !shouldAnimate()) return;
  last = 0;
  frameId = requestAnimationFrame(animate);
};

const setPlaying = next => {
  playing = next;
  toggle.setAttribute('aria-pressed', String(playing));
  if (playing) {
    seek.value = String(elapsed);
    paint(elapsed);
    start();
  } else {
    stop();
  }
};

document.querySelector('#open').onclick = () => {
  screen.hidden = false;
  paint(elapsed);
  start();
};
// 关闭只停止绘制并隐藏，播放状态保持不变；重新打开后按原状态继续
document.querySelector('#close').onclick = () => {
  stop();
  screen.hidden = true;
};
toggle.onclick = () => setPlaying(!playing);
// 定位只重绘当前帧，不改变播放状态
seek.oninput = () => {
  elapsed = Math.max(0, Math.min(END, Number(seek.value)));
  last = 0;
  paint(elapsed);
  if (playing && elapsed >= END) setPlaying(false);
};
document.addEventListener('visibilitychange', () => {
  stop();
  if (!document.hidden && playing) start();
});

setPlaying(false);
