const station = document.querySelector('#station');
const cue = document.querySelector('#cue');
const status = document.querySelector('#status');
const audio = document.querySelector('#audio');
const segments = {
  east: [{ start: 0.65, end: 1.48 }, { start: 2.15, end: 3.02 }],
  west: [{ start: 0.45, end: 1.12 }, { start: 1.82, end: 2.72 }],
};
const urls = { east: '/east.wav', west: '/west.wav' };

// 同一站同一段成功试听后,本页内直接重播,不再发起任何媒体请求。
const clipCache = new Map();
// 每个录音文件只需解析一次头部。
const infoCache = new Map();
// 每次试听/停止/收起都生成新的代次,迟到的旧加载结果一律作废。
let generation = 0;
let activeController = null;

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const isAbort = error => error?.name === 'AbortError';

// 只拉取文件前缀以解析 RIFF 结构,支持 fmt/data 块不在固定位置的 WAV。
async function loadWavInfo(url, signal) {
  const cached = infoCache.get(url);
  if (cached) return cached;
  let prefixSize = 64;
  for (;;) {
    const { buffer, total } = await fetchRange(url, 0, prefixSize - 1, signal);
    const view = new DataView(buffer);
    if (view.byteLength < 12 || view.getUint32(0, false) !== 0x52494646 || view.getUint32(8, false) !== 0x57415645) {
      throw new Error('录音格式不可用');
    }
    let offset = 12;
    let fmt = null;
    let dataOffset = null;
    let dataLength = null;
    while (offset + 8 <= view.byteLength) {
      const id = view.getUint32(offset, false);
      const size = view.getUint32(offset + 4, true);
      const body = offset + 8;
      if (id === 0x666d7420 && body + 16 <= view.byteLength) {
        fmt = {
          audioFormat: view.getUint16(body, true),
          channels: view.getUint16(body + 2, true),
          sampleRate: view.getUint32(body + 4, true),
          blockAlign: view.getUint16(body + 12, true),
          bitsPerSample: view.getUint16(body + 14, true),
        };
      } else if (id === 0x64617461) {
        dataOffset = body;
        dataLength = size;
      }
      if (fmt && dataOffset !== null) break;
      offset = body + size + (size % 2);
    }
    if (fmt && dataOffset !== null) {
      if (fmt.audioFormat !== 1 || fmt.channels === 0 || fmt.blockAlign === 0) {
        throw new Error('录音格式不可用');
      }
      const info = {
        channels: fmt.channels,
        sampleRate: fmt.sampleRate,
        blockAlign: fmt.blockAlign,
        dataOffset,
        dataLength: dataLength ?? total - dataOffset,
      };
      infoCache.set(url, info);
      return info;
    }
    if (prefixSize >= total) throw new Error('录音格式不可用');
    prefixSize = Math.min(prefixSize * 2, total);
  }
}

async function fetchRange(url, start, end, signal) {
  const response = await fetch(url, {
    headers: { Range: `bytes=${start}-${end}` },
    signal,
  });
  if (response.status !== 206) throw new Error('录音读取失败');
  const total = Number(response.headers.get('Content-Range')?.split('/')[1] ?? NaN);
  const buffer = await response.arrayBuffer();
  return { buffer, total };
}

// 把截出的 PCM 样本重新包成带完整 RIFF 头的 WAV,声音和时序与原文件对应区间一致。
function buildClipWav(pcm, info) {
  const header = new ArrayBuffer(44);
  const view = new DataView(header);
  const dataLength = pcm.byteLength;
  view.setUint32(0, 0x52494646, false);
  view.setUint32(4, 36 + dataLength, true);
  view.setUint32(8, 0x57415645, false);
  view.setUint32(12, 0x666d7420, false);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, info.channels, true);
  view.setUint32(24, info.sampleRate, true);
  view.setUint32(28, info.sampleRate * info.blockAlign, true);
  view.setUint16(32, info.blockAlign, true);
  view.setUint16(34, (info.blockAlign / info.channels) * 8, true);
  view.setUint32(36, 0x64617461, false);
  view.setUint32(40, dataLength, true);
  return new Blob([header, pcm], { type: 'audio/wav' });
}

async function loadClip(stationId, cueIndex, signal) {
  const key = `${stationId}:${cueIndex}`;
  const cached = clipCache.get(key);
  if (cached) return cached;

  const url = urls[stationId];
  const segment = segments[stationId][cueIndex];
  // 短暂读取失败后在原处重试;AbortError 不重试,直接交给代次判定。
  let attempt = 0;
  let lastError;
  let info;
  while (attempt < 3) {
    try {
      info = await loadWavInfo(url, signal);
      break;
    } catch (error) {
      if (isAbort(error)) throw error;
      lastError = error;
      attempt += 1;
      if (attempt < 3) await delay(150 * attempt);
    }
  }
  if (!info) throw lastError ?? new Error('录音读取失败');

  const startSample = Math.max(0, Math.floor(segment.start * info.sampleRate));
  const endSample = Math.min(
    Math.floor(info.dataLength / info.blockAlign),
    Math.ceil(segment.end * info.sampleRate),
  );
  const byteStart = info.dataOffset + startSample * info.blockAlign;
  const byteEnd = info.dataOffset + endSample * info.blockAlign - 1;

  attempt = 0;
  let pcm;
  while (attempt < 3) {
    try {
      ({ buffer: pcm } = await fetchRange(url, byteStart, byteEnd, signal));
      break;
    } catch (error) {
      if (isAbort(error)) throw error;
      lastError = error;
      attempt += 1;
      if (attempt < 3) await delay(150 * attempt);
    }
  }
  if (!pcm) throw lastError ?? new Error('录音读取失败');

  const blob = buildClipWav(pcm, info);
  const objectUrl = URL.createObjectURL(blob);
  clipCache.set(key, objectUrl);
  return objectUrl;
}

document.querySelector('#play').onclick = async () => {
  const token = ++generation;
  activeController?.abort();
  const controller = new AbortController();
  activeController = controller;

  const selectedStation = station.value;
  const selectedCue = Number(cue.value);
  status.textContent = '正在读取播报';
  audio.hidden = false;
  try {
    const clipUrl = await loadClip(selectedStation, selectedCue, controller.signal);
    // 快速换台/换段后,旧代次的迟到结果不允许开始播放。
    if (token !== generation) return;
    if (audio.src !== clipUrl) audio.src = clipUrl;
    audio.dataset.station = selectedStation;
    audio.dataset.cue = String(selectedCue);
    await audio.play();
    if (token !== generation) return;
    status.textContent = `正在播放 ${selectedStation} ${segments[selectedStation][selectedCue].end}s`;
  } catch (error) {
    if (isAbort(error) || token !== generation) return;
    status.textContent = error.message || '录音读取失败';
  }
};

document.querySelector('#stop').onclick = () => {
  generation += 1;
  activeController?.abort();
  activeController = null;
  audio.pause();
  status.textContent = '已停止';
};

document.querySelector('#close').onclick = () => {
  generation += 1;
  activeController?.abort();
  activeController = null;
  audio.pause();
  audio.hidden = true;
};
