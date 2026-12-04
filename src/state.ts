/**
 * 应用状态与集中式派生计算。
 * 所有派生音频（分层贡献、混音、窗口、预览、统计）都在这里算，
 * UI、播放、导出只消费同一份结果，避免三条数据路径出现偏差。
 */
import {
  applyPreview,
  channelContribution,
  computeStats,
  generateSource,
  makeChannel,
  mixAll,
  sliceWindow,
  type ChannelConfig,
  type PreviewMode,
  type SampleRate,
  type SourceKind,
} from './dsp.ts';
import type { WavFormat } from './wav.ts';

export interface LayerVisibility {
  source: boolean;
  main: boolean;
  r1: boolean;
  r2: boolean;
  mix: boolean;
}

export interface AppState {
  sampleRate: SampleRate;
  sourceKind: SourceKind;
  /** 顺序固定：主声、反射1、反射2 */
  channels: [ChannelConfig, ChannelConfig, ChannelConfig];
  windowStart: number;
  windowLength: number;
  previewMode: PreviewMode;
  wavFormat: WavFormat;
  layers: LayerVisibility;
}

export const CHANNEL_NAMES = ['主声', '反射 1', '反射 2'] as const;

export function defaultState(sampleRate: SampleRate = 48000): AppState {
  return {
    sampleRate,
    sourceKind: 'impulse',
    channels: [
      makeChannel({ enabled: true, delaySamples: 0, gain: 1 }),
      makeChannel({ enabled: true, delaySamples: Math.round(0.05 * sampleRate), gain: 0.7 }),
      makeChannel({ enabled: true, delaySamples: Math.round(0.075 * sampleRate), gain: 0.5 }),
    ],
    windowStart: 0,
    windowLength: Math.round(0.5 * sampleRate),
    previewMode: 'off',
    wavFormat: 'float32',
    layers: { source: true, main: true, r1: true, r2: true, mix: true },
  };
}

/** 需求第 5 条的验算预设：48kHz、50ms、两路反相同幅抵消。 */
export function cancellationPreset(state: AppState): AppState {
  const d = Math.round(0.05 * state.sampleRate);
  return {
    ...state,
    channels: [
      makeChannel({ enabled: false, delaySamples: 0, gain: 1 }),
      makeChannel({ enabled: true, delaySamples: d, gain: 1, invert: false }),
      makeChannel({ enabled: true, delaySamples: d, gain: 1, invert: true }),
    ],
    windowStart: 0,
    windowLength: Math.round(0.3 * state.sampleRate),
    previewMode: 'off',
  };
}

export interface DerivedAudio {
  source: Float32Array;
  contributions: [Float32Array, Float32Array, Float32Array];
  mix: Float32Array;
  /** 窗口内各层（同一时间窗，越界补静音） */
  winSource: Float32Array;
  winContributions: [Float32Array, Float32Array, Float32Array];
  winMix: Float32Array;
  /** 预览处理后的窗口混音（播放与导出共用） */
  previewData: Float32Array;
  previewGain: number;
  previewNote: string;
  referenceRms: number;
  mixLength: number;
}

export function derive(state: AppState): DerivedAudio {
  const { sampleRate, channels, windowStart, windowLength } = state;
  const source = generateSource(state.sourceKind, sampleRate);
  const mixLength = Math.max(
    mixAll(source, channels).length,
    windowStart + windowLength,
  );
  const contributions = channels.map((ch) =>
    channelContribution(source, ch, mixLength),
  ) as [Float32Array, Float32Array, Float32Array];
  const mix = mixAll(source, channels);
  const fullMix = new Float32Array(mixLength);
  fullMix.set(mix, 0);

  const winSource = sliceWindow(source, windowStart, windowLength);
  const winContributions = contributions.map((c) =>
    sliceWindow(c, windowStart, windowLength),
  ) as [Float32Array, Float32Array, Float32Array];
  const winMix = sliceWindow(fullMix, windowStart, windowLength);

  // 响度参考：干声在同一窗口下的 RMS
  const referenceRms = computeStats(winSource, sampleRate).rms;
  const preview = applyPreview(winMix, state.previewMode, referenceRms);

  return {
    source,
    contributions,
    mix: fullMix,
    winSource,
    winContributions,
    winMix,
    previewData: preview.data,
    previewGain: preview.gainApplied,
    previewNote: preview.note,
    referenceRms,
    mixLength,
  };
}

/** 把状态约束到合法范围（采样点非负整数、窗口不越界等）。 */
export function clampState(state: AppState): AppState {
  const sr = state.sampleRate;
  const channels = state.channels.map((ch) => ({
    ...ch,
    delaySamples: Math.max(0, Math.round(ch.delaySamples)),
    gain: Math.min(2, Math.max(0, ch.gain)),
  })) as [ChannelConfig, ChannelConfig, ChannelConfig];

  const provisional: AppState = { ...state, channels };
  const mixLen = mixAll(generateSource(state.sourceKind, sr), channels).length;
  const maxLen = Math.max(1, mixLen);
  const windowLength = Math.min(maxLen, Math.max(1, Math.round(state.windowLength)));
  const windowStart = Math.min(
    Math.max(0, Math.round(state.windowStart)),
    Math.max(0, maxLen - 1),
  );
  return { ...provisional, windowStart, windowLength };
}
