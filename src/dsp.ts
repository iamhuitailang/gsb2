/**
 * 回声/延迟实验核心 DSP。
 * 全部为无 DOM 依赖的纯函数，浏览器与 Node 测试共用同一份实现，
 * 保证屏幕上看到的波形、耳朵听到的声音、导出的文件来自同一条数据路径。
 */

export type SourceKind = 'impulse' | 'double' | 'chirp';

export const SOURCE_KINDS: { id: SourceKind; label: string }[] = [
  { id: 'impulse', label: '单脉冲' },
  { id: 'double', label: '双脉冲' },
  { id: 'chirp', label: '短扫频' },
];

export const SAMPLE_RATES = [44100, 48000, 96000] as const;
export type SampleRate = (typeof SAMPLE_RATES)[number];
export const DEFAULT_SAMPLE_RATE: SampleRate = 48000;

/** 合成源固定长度（秒），三种源共用一条时间轴，窗口尾部补静音时以此为“下一段不会被拼入”的边界。 */
export const SOURCE_DURATION_SEC = 0.3;
/** 合成源峰值幅度（线性）。 */
export const SOURCE_PEAK = 0.8;

function hannWindow(n: number, length: number): number {
  if (length <= 1) return 1;
  return 0.5 * (1 - Math.cos((2 * Math.PI * n) / (length - 1)));
}

/**
 * 生成一段合成源（单声道）。
 * - impulse：位于 40ms 的单位宽脉冲
 * - double：40ms 与 120ms 两个同幅脉冲
 * - chirp：30ms 起、200ms 长的 200Hz→4kHz 线性上扫频，Hann 包络
 */
export function generateSource(kind: SourceKind, sampleRate: number): Float32Array {
  const total = Math.round(SOURCE_DURATION_SEC * sampleRate);
  const out = new Float32Array(total);

  if (kind === 'impulse') {
    out[Math.round(0.04 * sampleRate)] = SOURCE_PEAK;
    return out;
  }

  if (kind === 'double') {
    out[Math.round(0.04 * sampleRate)] = SOURCE_PEAK;
    out[Math.round(0.12 * sampleRate)] = SOURCE_PEAK;
    return out;
  }

  // chirp
  const start = Math.round(0.03 * sampleRate);
  const sweepLen = Math.round(0.2 * sampleRate);
  const f0 = 200;
  const f1 = 4000;
  const duration = sweepLen / sampleRate;
  // 瞬时频率对时间线性变化的相位积分：phi(t) = 2π(f0·t + (f1-f0)/(2T)·t²)
  for (let i = 0; i < sweepLen && start + i < total; i++) {
    const t = i / sampleRate;
    const phase =
      2 * Math.PI * (f0 * t + ((f1 - f0) / (2 * duration)) * t * t);
    out[start + i] = SOURCE_PEAK * hannWindow(i, sweepLen) * Math.sin(phase);
  }
  return out;
}

/** 线性插值重采样，仅用于播放时把工程采样率适配到 AudioContext 实际采样率。 */
export function linearResample(
  input: Float32Array,
  fromRate: number,
  toRate: number,
): Float32Array {
  if (fromRate === toRate) return input.slice();
  const outLen = Math.max(1, Math.round((input.length * toRate) / fromRate));
  const out = new Float32Array(outLen);
  const ratio = fromRate / toRate;
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const frac = pos - i0;
    const a = input[i0] ?? 0;
    const b = input[i0 + 1] ?? 0;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

export interface ChannelConfig {
  enabled: boolean;
  /** 延迟，单位为采样点（整数），可精确落点 */
  delaySamples: number;
  /** 线性增益 0..2 */
  gain: number;
  /** 反相开关，等价于增益取负 */
  invert: boolean;
}

export function effectiveGain(ch: Pick<ChannelConfig, 'gain' | 'invert'>): number {
  return ch.invert ? -ch.gain : ch.gain;
}

/** 反射（或主声）第一个样点到达的准确样点序号。 */
export function arrivalSample(ch: Pick<ChannelConfig, 'delaySamples'>): number {
  return Math.max(0, Math.round(ch.delaySamples));
}

export function makeChannel(
  partial: Partial<ChannelConfig> = {},
): ChannelConfig {
  return {
    enabled: true,
    delaySamples: 0,
    gain: 1,
    invert: false,
    ...partial,
  };
}

/** 混合后需要的总长度：取各路“延迟 + 源长度”的最大值。 */
export function mixLength(source: Float32Array, channels: ChannelConfig[]): number {
  let len = source.length;
  for (const ch of channels) {
    if (ch.enabled) len = Math.max(len, arrivalSample(ch) + source.length);
  }
  return len;
}

/** 单路在全长时间轴上的贡献（其它位置为 0），用于分层波形与抵消观察。 */
export function channelContribution(
  source: Float32Array,
  ch: ChannelConfig,
  length?: number,
): Float32Array {
  const len = length ?? arrivalSample(ch) + source.length;
  const out = new Float32Array(len);
  if (!ch.enabled) return out;
  const g = effectiveGain(ch);
  const d = arrivalSample(ch);
  const n = Math.min(source.length, len - d);
  for (let i = 0; i < n; i++) out[d + i] = source[i] * g;
  return out;
}

/** 主声 + 全部反射逐样点叠加。 */
export function mixAll(
  source: Float32Array,
  channels: ChannelConfig[],
): Float32Array {
  const len = mixLength(source, channels);
  const mix = new Float32Array(len);
  // 单路贡献用一个临时 Float32 槽承接，使 source*gain 先按 32 位规则量化；
  // 这样同幅反相两路产生的是位模式相同、符号相反的两个数，
  // 相加严格为 0（避免 64 位乘积直接累加时的双重舍入残差）。
  const slot = new Float32Array(1);
  for (const ch of channels) {
    if (!ch.enabled) continue;
    const g = effectiveGain(ch);
    const d = arrivalSample(ch);
    const n = Math.min(source.length, len - d);
    for (let i = 0; i < n; i++) {
      slot[0] = source[i] * g;
      mix[d + i] += slot[0];
    }
  }
  return mix;
}

export interface AudioWindow {
  /** 窗口起点（采样点，含） */
  startSample: number;
  /** 窗口长度（采样点） */
  lengthSamples: number;
}

/**
 * 按窗口截取，越界部分一律补 0（静音），绝不回绕拼接下一段。
 * 波形、播放、导出共用这一个函数，保证“从同一位置开始、尾部补静音”。
 */
export function sliceWindow(
  buf: Float32Array,
  startSample: number,
  lengthSamples: number,
): Float32Array {
  const out = new Float32Array(lengthSamples);
  const begin = Math.max(0, startSample);
  const end = Math.min(buf.length, startSample + lengthSamples);
  if (end > begin) out.set(buf.subarray(begin, end), begin - startSample);
  return out;
}

export interface BufferStats {
  /** 最大绝对幅度（线性） */
  peak: number;
  /** 峰值所在样点（取绝对幅度最大者，记录带符号原值） */
  peakSample: number;
  /** 峰值的带符号值 */
  peakSigned: number;
  rms: number;
  lengthSamples: number;
  durationSec: number;
}

export function computeStats(buf: Float32Array, sampleRate: number): BufferStats {
  let peak = 0;
  let peakSigned = 0;
  let peakSample = 0;
  let sumSq = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = buf[i];
    const a = Math.abs(v);
    if (a > peak) {
      peak = a;
      peakSigned = v;
      peakSample = i;
    }
    sumSq += v * v;
  }
  return {
    peak,
    peakSample,
    peakSigned,
    rms: buf.length > 0 ? Math.sqrt(sumSq / buf.length) : 0,
    lengthSamples: buf.length,
    durationSec: buf.length / sampleRate,
  };
}

/** 从 from 起第一个非零样点，找不到返回 -1。 */
export function firstNonZero(buf: Float32Array, from = 0): number {
  for (let i = Math.max(0, from); i < buf.length; i++) {
    if (buf[i] !== 0) return i;
  }
  return -1;
}

export interface PeakLimitResult {
  data: Float32Array;
  /** 实际施加的线性增益；1 表示原本未超限、未改动 */
  gainApplied: number;
  clippedBefore: boolean;
}

/**
 * 峰值限制预览：整体等比缩放到 target（默认 0.99）以内。
 * 不做动态压缩，仅做一次静态归一，保证可解释、可验算。
 */
export function applyPeakLimit(
  buf: Float32Array,
  target = 0.99,
): PeakLimitResult {
  const stats = computeStats(buf, 48000);
  if (stats.peak <= target || stats.peak === 0) {
    return { data: buf.slice(), gainApplied: 1, clippedBefore: false };
  }
  const gain = target / stats.peak;
  const out = new Float32Array(buf.length);
  for (let i = 0; i < buf.length; i++) out[i] = buf[i] * gain;
  return { data: out, gainApplied: gain, clippedBefore: true };
}

export type PreviewMode = 'off' | 'loudness' | 'limit';

/** 无干声参考时的兜底目标 RMS。 */
export const LOUDNESS_TARGET_RMS = 0.2;

export interface PreviewResult {
  data: Float32Array;
  /** 实际施加的线性增益，1 表示未改动 */
  gainApplied: number;
  note: string;
}

/**
 * 响度保留预览：把混音归一到干声同一窗口的参考 RMS，
 * 使不同延迟/增益档听起来与干声响度一致（多反射叠加会抬高能量，这里把增益找回来）。
 * 干声或当前信号为全静音时不处理。
 */
export function applyLoudnessNormalize(
  buf: Float32Array,
  referenceRms: number,
  fallbackTargetRms: number = LOUDNESS_TARGET_RMS,
): PreviewResult {
  const rms = computeStats(buf, 48000).rms;
  if (rms <= 1e-9) {
    return { data: buf.slice(), gainApplied: 1, note: '信号为静音，未做响度处理' };
  }
  const targetRms = referenceRms > 1e-9 ? referenceRms : fallbackTargetRms;
  const gain = targetRms / rms;
  const out = new Float32Array(buf.length);
  for (let i = 0; i < buf.length; i++) out[i] = buf[i] * gain;
  return {
    data: out,
    gainApplied: gain,
    note: `按 RMS 归一到目标响度 ${targetRms.toFixed(4)}（干声参考 RMS=${referenceRms.toFixed(
      4,
    )}，当前 RMS=${rms.toFixed(4)}）`,
  };
}

/** 统一预览入口：关闭 / 响度保留 / 峰值限制。 */
export function applyPreview(
  buf: Float32Array,
  mode: PreviewMode,
  referenceRms: number,
): PreviewResult {
  if (mode === 'loudness') return applyLoudnessNormalize(buf, referenceRms);
  if (mode === 'limit') {
    const r = applyPeakLimit(buf);
    return {
      data: r.data,
      gainApplied: r.gainApplied,
      note: r.clippedBefore
        ? `峰值超限，整体缩放到 0.99（增益 ${r.gainApplied.toFixed(4)}）`
        : '峰值未超限，未改动',
    };
  }
  return { data: buf.slice(), gainApplied: 1, note: '预览关闭，原样输出' };
}
