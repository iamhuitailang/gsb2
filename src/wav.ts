/**
 * 最小 WAV 编解码：32-bit float 与 16-bit PCM，单声道。
 * 导出与“回读核对”走同一对函数，回读的是真实字节而不是内存里的原数组。
 */

export type WavFormat = 'float32' | 'pcm16';

export interface DecodedWav {
  format: WavFormat;
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  data: Float32Array;
}

const WAVE_FORMAT_PCM = 1;
const WAVE_FORMAT_IEEE_FLOAT = 3;

export function encodeWav(
  data: Float32Array,
  sampleRate: number,
  format: WavFormat,
): ArrayBuffer {
  const bitsPerSample = format === 'float32' ? 32 : 16;
  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = bytesPerSample; // 单声道
  const dataBytes = data.length * bytesPerSample;
  const audioFormat = format === 'float32' ? WAVE_FORMAT_IEEE_FLOAT : WAVE_FORMAT_PCM;
  // float 约定带一个 fact chunk
  const factBytes = format === 'float32' ? 12 : 0;
  const riffSize = 4 + (8 + 16) + factBytes + (8 + dataBytes);

  const buf = new ArrayBuffer(8 + riffSize);
  const dv = new DataView(buf);
  let p = 0;
  const writeStr = (s: string) => {
    for (let i = 0; i < s.length; i++) dv.setUint8(p++, s.charCodeAt(i));
  };
  const writeU32 = (v: number) => {
    dv.setUint32(p, v, true);
    p += 4;
  };
  const writeU16 = (v: number) => {
    dv.setUint16(p, v, true);
    p += 2;
  };

  writeStr('RIFF');
  writeU32(riffSize);
  writeStr('WAVE');

  writeStr('fmt ');
  writeU32(16);
  writeU16(audioFormat);
  writeU16(1); // 单声道
  writeU32(sampleRate);
  writeU32(sampleRate * blockAlign); // byte rate
  writeU16(blockAlign);
  writeU16(bitsPerSample);

  if (format === 'float32') {
    writeStr('fact');
    writeU32(4);
    writeU32(data.length);
  }

  writeStr('data');
  writeU32(dataBytes);
  if (format === 'float32') {
    for (let i = 0; i < data.length; i++) dv.setFloat32(p, data[i], true), (p += 4);
  } else {
    for (let i = 0; i < data.length; i++) {
      const clamped = Math.max(-1, Math.min(1, data[i]));
      // 对称量化，避免 -1 映射不到 -32768
      const int16 =
        clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
      dv.setInt16(p, Math.max(-32768, Math.min(32767, int16)), true);
      p += 2;
    }
  }
  return buf;
}

export function decodeWav(buffer: ArrayBuffer): DecodedWav {
  const dv = new DataView(buffer);
  let p = 0;
  const readStr = (n: number) => {
    let s = '';
    for (let i = 0; i < n; i++) s += String.fromCharCode(dv.getUint8(p++));
    return s;
  };
  const readU32 = () => {
    const v = dv.getUint32(p, true);
    p += 4;
    return v;
  };
  const readU16 = () => {
    const v = dv.getUint16(p, true);
    p += 2;
    return v;
  };

  if (readStr(4) !== 'RIFF') throw new Error('不是合法的 WAV 文件（缺少 RIFF 标识）');
  readU32(); // riff size，跳过
  if (readStr(4) !== 'WAVE') throw new Error('不是合法的 WAV 文件（缺少 WAVE 标识）');
  // 此时 p=12，指向第一个 chunk
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataBytes = 0;

  while (p + 8 <= buffer.byteLength) {
    const id = readStr(4);
    const size = readU32();
    const bodyStart = p;
    if (id === 'fmt ') {
      audioFormat = readU16();
      channels = readU16();
      sampleRate = readU32();
      p += 4; // byte rate
      p += 2; // block align
      bitsPerSample = readU16();
    } else if (id === 'data') {
      dataOffset = bodyStart;
      dataBytes = size;
    }
    p = bodyStart + size + (size % 2); // chunk 按字对齐
  }

  if (dataOffset < 0) throw new Error('WAV 缺少 data chunk');
  if (channels !== 1) throw new Error(`回读仅支持单声道，实际 ${channels} 声道`);

  const format: WavFormat =
    audioFormat === WAVE_FORMAT_IEEE_FLOAT
      ? 'float32'
      : audioFormat === WAVE_FORMAT_PCM
        ? 'pcm16'
        : (() => {
            throw new Error(`不支持的 audioFormat: ${audioFormat}`);
          })();
  if (format === 'float32' && bitsPerSample !== 32) {
    throw new Error(`不支持的 float 位深: ${bitsPerSample}`);
  }
  if (format === 'pcm16' && bitsPerSample !== 16) {
    throw new Error(`不支持的 PCM 位深: ${bitsPerSample}`);
  }

  const bytesPerSample = bitsPerSample / 8;
  const available = Math.max(0, buffer.byteLength - dataOffset);
  if (dataBytes > available) {
    throw new Error(
      `WAV 数据被截断：声明 ${dataBytes} 字节，实际只剩 ${available} 字节`,
    );
  }
  const frameCount = Math.floor(dataBytes / bytesPerSample);
  const data = new Float32Array(frameCount);
  let q = dataOffset;
  if (format === 'float32') {
    for (let i = 0; i < frameCount; i++) {
      data[i] = dv.getFloat32(q, true);
      q += 4;
    }
  } else {
    for (let i = 0; i < frameCount; i++) {
      const int16 = dv.getInt16(q, true);
      q += 2;
      data[i] = int16 < 0 ? int16 / 32768 : int16 / 32767;
    }
  }

  return { format, sampleRate, channels, bitsPerSample, data };
}
