const station = document.querySelector('#station');
const cue = document.querySelector('#cue');
const status = document.querySelector('#status');
const audio = document.querySelector('#audio');
const segments = {
  east: [{ start: 0.65, end: 1.48 }, { start: 2.15, end: 3.02 }],
  west: [{ start: 0.45, end: 1.12 }, { start: 1.82, end: 2.72 }],
};
const urls = { east: '/east.wav', west: '/west.wav' };

for (const url of Object.values(urls)) fetch(url).catch(() => {});
document.querySelector('#play').onclick = async () => {
  const selectedStation = station.value;
  const selectedCue = Number(cue.value);
  status.textContent = '正在读取播报';
  audio.hidden = false;
  try {
    const response = await fetch(urls[selectedStation], { cache: 'reload' });
    if (!response.ok) throw new Error('录音不可用');
    const blob = await response.blob();
    const old = audio.src;
    audio.src = URL.createObjectURL(blob);
    if (old.startsWith('blob:')) URL.revokeObjectURL(old);
    audio.dataset.station = selectedStation;
    audio.dataset.cue = String(selectedCue);
    await audio.play();
    status.textContent = `正在播放 ${selectedStation} ${segments[selectedStation][selectedCue].end}s`;
  } catch (error) {
    status.textContent = error.message;
  }
};
document.querySelector('#stop').onclick = () => {
  audio.pause();
  status.textContent = '已停止';
};
document.querySelector('#close').onclick = () => {
  audio.pause();
  audio.hidden = true;
};
