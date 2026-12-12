const screen = document.querySelector('#screen');
const ctx = screen.getContext('2d');
const subtitle = document.querySelector('#subtitle');
const seek = document.querySelector('#seek');
const cues = [[0, '卷片就绪'], [900, '进场静音'], [2400, '信号接通'], [3450, '演示结束']];
let playing = false;
let elapsed = 0;
let last = 0;
const paint = at => {
  const caption = cues.find((item, index) => at <= (cues[index + 1]?.[0] ?? Infinity))[1];
  ctx.fillStyle = '#192e28';
  ctx.fillRect(0, 0, screen.width, screen.height);
  ctx.fillStyle = '#e1f1df';
  ctx.font = '26px system-ui';
  ctx.fillText(caption, 18, 90);
  subtitle.dataset.time = at.toFixed(0);
  subtitle.textContent = caption;
};
const animate = now => {
  if (playing) elapsed += now - (last || now);
  last = now;
  paint(Math.min(3900, elapsed));
  seek.value = String(Math.min(3900, elapsed));
  requestAnimationFrame(animate);
};
document.querySelector('#open').onclick = () => {
  screen.hidden = false;
  requestAnimationFrame(animate);
};
document.querySelector('#close').onclick = () => { screen.hidden = true; };
document.querySelector('#toggle').onclick = () => { playing = !playing; };
seek.oninput = () => { elapsed = Number(seek.value); paint(elapsed); };
