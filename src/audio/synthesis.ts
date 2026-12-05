/**
 * 本地合成：所有音频均由确定性 PRNG 生成，刷新与测试结果完全可复现。
 *
 * 主示例的三层声音：
 *   1. 棕色噪声 —— 低频底声
 *   2. 缓慢慢漂移的窄带正弦 —— 房间嗡声
 *   3. 若干短促脉冲 —— 排练中的敲击/打点
 * 候选段 B 内额外藏一个窄带摩擦声（不应该被复制的事件）。
 */
import {
  AudioClip,
  AudioEvent,
  Candidate,
  CANDIDATE_DURATION_S,
  MAIN_DURATION_S,
  SAMPLE_RATE,
  VERIFY_DURATION_S,
} from './types';
import { Rng, onePoleLowpass } from './rng';

const PULSE_PEAK = 0.32;
const PULSE_LEN_MS = 32;
const PULSE_FREQ = 650;

function addPulse(samples: Float32Array, centerFrame: number, peak = PULSE_PEAK): AudioEvent {
  const len = Math.round((PULSE_LEN_MS / 1000) * SAMPLE_RATE);
  const halfWidth = len / 2;
  for (let i = 0; i < len; i++) {
    const frame = Math.round(centerFrame - halfWidth) + i;
    if (frame < 0 || frame >= samples.length) continue;
    const window = Math.sin((Math.PI * i) / (len - 1)); // Hann
    samples[frame] += peak * window * Math.sin(2 * Math.PI * PULSE_FREQ * (i / SAMPLE_RATE));
  }
  return {
    frame: centerFrame,
    halfWidth,
    kind: 'pulse',
    peak,
    label: '短脉冲',
  };
}

/** 窄带摩擦声：带颤音的低频正弦，Hann 包络，用来模拟“椅子吱呀” */
function addHiddenWarble(samples: Float32Array, centerFrame: number): AudioEvent {
  const durationMs = 110;
  const len = Math.round((durationMs / 1000) * SAMPLE_RATE);
  const halfWidth = len / 2;
  let phase = 0;
  for (let i = 0; i < len; i++) {
    const frame = Math.round(centerFrame - halfWidth) + i;
    if (frame < 0 || frame >= samples.length) continue;
    const t = i / SAMPLE_RATE;
    const window = Math.sin((Math.PI * i) / (len - 1));
    const freq = 260 + 40 * Math.sin(2 * Math.PI * 7 * t);
    phase += (2 * Math.PI * freq) / SAMPLE_RATE;
    samples[frame] += 0.22 * window * Math.sin(phase);
  }
  return {
    frame: centerFrame,
    halfWidth,
    kind: 'hidden',
    peak: 0.22,
    label: '疑似椅子摩擦声（隐藏事件）',
  };
}

export interface MainClipPlan {
  pulseTimesS: number[];
  hiddenEventTimeS: number;
  candidateA: { startS: number };
  candidateB: { startS: number };
}

/** 主示例的固定“乐谱”，UI 与测试共用同一份时间表 */
export const MAIN_PLAN: MainClipPlan = {
  pulseTimesS: [0.72, 2.45, 3.38, 4.05, 5.3, 7.42],
  hiddenEventTimeS: 6.62,
  candidateA: { startS: 1.0 },
  candidateB: { startS: 6.0 },
};

export function buildMainClip(seed = 20261206): AudioClip {
  const rng = new Rng(seed);
  const length = MAIN_DURATION_S * SAMPLE_RATE;
  const samples = new Float32Array(length);
  const events: AudioEvent[] = [];

  // 1) 低频底声：白噪声经一阶低通变成棕色噪声
  let brown = 0;
  for (let n = 0; n < length; n++) {
    brown = onePoleLowpass(brown, rng.gaussian(1), 0.025);
    samples[n] = brown * 0.55;
  }

  // 2) 缓慢漂移的窄带声（相位逐帧积分，频率连续变化）
  let phase = 0;
  for (let n = 0; n < length; n++) {
    const t = n / SAMPLE_RATE;
    const freq = 400 + 80 * Math.sin((2 * Math.PI * t) / 9.3) + 30 * Math.sin((2 * Math.PI * t) / 3.7);
    phase += (2 * Math.PI * freq) / SAMPLE_RATE;
    samples[n] += 0.022 * Math.sin(phase);
  }

  // 3) 短促脉冲
  for (const t of MAIN_PLAN.pulseTimesS) {
    events.push(addPulse(samples, Math.round(t * SAMPLE_RATE)));
  }

  // 候选段 B 内的隐藏事件
  const hidden = addHiddenWarble(samples, Math.round(MAIN_PLAN.hiddenEventTimeS * SAMPLE_RATE));
  events.push(hidden);

  events.sort((a, b) => a.frame - b.frame);
  return { name: '合成排练录音（主示例）', sampleRate: SAMPLE_RATE, samples, events };
}

/** 从主示例切出两个背景候选段，事件坐标换算成段内局部帧 */
export function buildCandidates(clip: AudioClip): Candidate[] {
  const len = CANDIDATE_DURATION_S * SAMPLE_RATE;
  return (['A', 'B'] as const).map((id) => {
    const startS = id === 'A' ? MAIN_PLAN.candidateA.startS : MAIN_PLAN.candidateB.startS;
    const startFrame = Math.round(startS * SAMPLE_RATE);
    const events = clip.events
      .filter((e) => e.frame >= startFrame && e.frame < startFrame + len)
      .map((e) => ({ ...e, frame: e.frame - startFrame }));
    return { id, startFrame, length: len, events };
  });
}

/**
 * 校验小样：固定 1kHz 底声 + 两个脉冲。
 * 用来客观验证“缺口填好且原脉冲仍在原时刻”。
 */
export function buildVerificationClip(seed = 77001): AudioClip {
  const rng = new Rng(seed);
  const length = VERIFY_DURATION_S * SAMPLE_RATE;
  const samples = new Float32Array(length);
  const events: AudioEvent[] = [];

  for (let n = 0; n < length; n++) {
    // 固定 1kHz 底声，叠一层很轻的棕色噪声避免绝对纯净
    samples[n] = 0.12 * Math.sin(2 * Math.PI * 1000 * (n / SAMPLE_RATE));
  }
  let brown = 0;
  for (let n = 0; n < length; n++) {
    brown = onePoleLowpass(brown, rng.gaussian(1), 0.03);
    samples[n] += brown * 0.02;
  }

  for (const t of [1.2, 2.85]) {
    events.push(addPulse(samples, Math.round(t * SAMPLE_RATE), 0.3));
  }
  events.sort((a, b) => a.frame - b.frame);
  return { name: '1kHz 校验小样', sampleRate: SAMPLE_RATE, samples, events };
}
