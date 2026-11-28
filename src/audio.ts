import { Beat } from './timeline';

export const SAMPLE_RATE = 48000;
const CLICK_SEC = 0.08;

/**
 * 按"成片时间线"离线合成报拍音轨:
 * 只有 kept 的报拍会被写进去,位置 = 该拍的成片时刻 recMs。
 * 暂停区间不占时长,因此接回处不会有静音空洞,也不会重播上一段。
 */
export async function renderBeatTrack(beats: Beat[], recDurationMs: number): Promise<AudioBuffer> {
  const frames = Math.max(1, Math.ceil((recDurationMs / 1000) * SAMPLE_RATE));
  const offline = new OfflineAudioContext(2, frames, SAMPLE_RATE);
  for (const b of beats) {
    if (!b.kept || b.recMs === null) continue;
    const osc = offline.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = b.index % 4 === 0 ? 1320 : 990; // 每 4 拍一个高音,便于数拍
    const gain = offline.createGain();
    const t = b.recMs / 1000;
    gain.gain.setValueAtTime(0.9, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + CLICK_SEC);
    osc.connect(gain).connect(offline.destination);
    osc.start(t);
    osc.stop(t + CLICK_SEC);
  }
  return offline.startRendering();
}

/** 把 AudioBuffer 切成 20ms 的 AudioData 喂给 AudioEncoder(时间戳即成片时间) */
export async function encodeAudioToMuxer(
  buf: AudioBuffer,
  addChunk: (chunk: EncodedAudioChunk, meta?: EncodedAudioChunkMetadata) => void,
): Promise<void> {
  const encoder = new AudioEncoder({
    output: (chunk, meta) => addChunk(chunk, meta),
    error: (e) => { throw e; },
  });
  encoder.configure({ codec: 'opus', sampleRate: SAMPLE_RATE, numberOfChannels: 2, bitrate: 128_000 });

  const CHUNK = 960; // 20ms @48k
  const left = buf.getChannelData(0);
  const right = buf.numberOfChannels > 1 ? buf.getChannelData(1) : left;
  for (let offset = 0; offset < buf.length; offset += CHUNK) {
    const n = Math.min(CHUNK, buf.length - offset);
    const data = new Float32Array(n * 2);
    data.set(left.subarray(offset, offset + n), 0);
    data.set(right.subarray(offset, offset + n), n);
    const audioData = new AudioData({
      format: 'f32-planar',
      sampleRate: SAMPLE_RATE,
      numberOfFrames: n,
      numberOfChannels: 2,
      timestamp: Math.round((offset / SAMPLE_RATE) * 1e6),
      data,
    });
    encoder.encode(audioData);
    audioData.close();
  }
  await encoder.flush();
  encoder.close();
}
