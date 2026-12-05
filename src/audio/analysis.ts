/**
 * 信号分析：RMS、dB 换算、低/高频带能量、候选段事件检测。
 * 全部为纯函数，输入 Float32Array，不依赖 DOM。
 */
import { AudioEvent, DetectedEvent, EventKind } from './types';
import { onePoleLowpass } from './rng';

export function rms(samples: Float32Array, start = 0, length = samples.length - start): number {
  const end = Math.min(start + length, samples.length);
  let sum = 0;
  let n = 0;
  for (let i = Math.max(0, start); i < end; i++) {
    sum += samples[i] * samples[i];
    n++;
  }
  return n > 0 ? Math.sqrt(sum / n) : 0;
}

export function toDb(linear: number): number {
  return 20 * Math.log10(Math.max(linear, 1e-7));
}

export function fromDb(db: number): number {
  return Math.pow(10, db / 20);
}

/**
 * 低/高频带功率：一阶低通分出低频，原信号减低频得到高频残差。
 * 返回两个频带的平均功率（幅度平方均值）。
 */
export function bandEnergies(
  samples: Float32Array,
  start: number,
  length: number,
  sampleRate: number,
  cutoffHz = 350,
): { low: number; high: number } {
  const coeff = (2 * Math.PI * cutoffHz) / sampleRate;
  let low = 0;
  let lowPower = 0;
  let highPower = 0;
  let n = 0;
  const end = Math.min(start + length, samples.length);
  for (let i = Math.max(0, start); i < end; i++) {
    low = onePoleLowpass(low, samples[i], coeff);
    const high = samples[i] - low;
    lowPower += low * low;
    highPower += high * high;
    n++;
  }
  return n > 0 ? { low: lowPower / n, high: highPower / n } : { low: 0, high: 0 };
}

/** 中位数（自适应噪声地板用） */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export interface DetectionOptions {
  windowMs?: number;
  hopMs?: number;
  /** 相对噪声地板高出多少 dB 视为事件 */
  thresholdDb?: number;
}

/**
 * 短时能量事件检测：滑动窗口 RMS + 高频通量，超过自适应地板即标记，
 * 相邻超阈窗口合并为一个事件。knownEvents 用来标注检测结果的已知身份。
 */
export function detectEvents(
  samples: Float32Array,
  sampleRate: number,
  knownEvents: AudioEvent[] = [],
  options: DetectionOptions = {},
): DetectedEvent[] {
  const windowMs = options.windowMs ?? 20;
  const hopMs = options.hopMs ?? 10;
  const thresholdDb = options.thresholdDb ?? 7;

  const win = Math.round((windowMs / 1000) * sampleRate);
  const hop = Math.round((hopMs / 1000) * sampleRate);
  if (samples.length < win) return [];

  const windowRms: number[] = [];
  const windowHigh: number[] = [];
  const windowStart: number[] = [];
  for (let start = 0; start + win <= samples.length; start += hop) {
    windowRms.push(rms(samples, start, win));
    windowHigh.push(bandEnergies(samples, start, win, sampleRate).high);
    windowStart.push(start);
  }

  const floor = median(windowRms) * 1.05;
  const floorDb = toDb(floor);
  const flux: number[] = windowHigh.map((h, i) => (i === 0 ? 0 : Math.max(0, h - windowHigh[i - 1])));

  const detected: DetectedEvent[] = [];
  let runStart = -1;
  let peakDb = -Infinity;
  let peakIndex = 0;

  const flush = (runEnd: number) => {
    if (runStart < 0) return;
    const centerFrame = windowStart[peakIndex] + win / 2;
    const halfWidth = (windowStart[runEnd] - windowStart[runStart] + win) / 2;
    const match = matchKnown(centerFrame, knownEvents);
    detected.push({
      frame: Math.round(centerFrame),
      halfWidth: Math.round(halfWidth),
      rmsDb: peakDb,
      flux: flux[peakIndex],
      knownKind: match,
    });
    runStart = -1;
    peakDb = -Infinity;
  };

  for (let i = 0; i < windowRms.length; i++) {
    const db = toDb(windowRms[i]);
    if (db >= floorDb + thresholdDb) {
      if (runStart < 0) runStart = i;
      if (db > peakDb) {
        peakDb = db;
        peakIndex = i;
      }
    } else {
      flush(i - 1);
    }
  }
  flush(windowRms.length - 1);
  return detected;
}

function matchKnown(frame: number, known: AudioEvent[]): EventKind | null {
  for (const e of known) {
    if (Math.abs(frame - e.frame) <= e.halfWidth + 0.02 * e.halfWidth) return e.kind;
  }
  return null;
}

/** 候选段比较结论：是否含事件、事件数、噪声地板、最响窗口 dB */
export interface CandidateReport {
  candidateId: 'A' | 'B';
  floorDb: number;
  peakWindowDb: number;
  detected: DetectedEvent[];
  /** 含任何已知/未知事件即不适合直接复制 */
  hasEvents: boolean;
  recommendation: 'clean' | 'contaminated';
}

export function analyzeCandidate(
  candidateId: 'A' | 'B',
  localSamples: Float32Array,
  sampleRate: number,
  knownEvents: AudioEvent[],
): CandidateReport {
  const detected = detectEvents(localSamples, sampleRate, knownEvents);
  const win = Math.round(0.02 * sampleRate);
  const hop = Math.round(0.01 * sampleRate);
  const levels: number[] = [];
  for (let start = 0; start + win <= localSamples.length; start += hop) {
    levels.push(rms(localSamples, start, win));
  }
  const floorDb = toDb(median(levels) * 1.05);
  const peakWindowDb = toDb(Math.max(...levels));
  const hasEvents = detected.length > 0;
  return {
    candidateId,
    floorDb,
    peakWindowDb,
    detected,
    hasEvents,
    recommendation: hasEvents ? 'contaminated' : 'clean',
  };
}
