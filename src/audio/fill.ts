/**
 * 缺口填补引擎：
 * - 只重写缺口区间（含两侧交叉渐变窗口），缺口之外的样点逐帧复制，
 *   所以缺口前后的脉冲不会随剪切移动；
 * - 等功率交叉渐变（sin/cos 曲线），保证接缝处功率不塌；
 * - 同时产出分段标注、接缝指标和邻近脉冲碰撞检查。
 */
import {
  AudioClip,
  Candidate,
  CollisionInfo,
  FillConfig,
  FillResult,
  FillSegment,
  SeamMetrics,
} from './types';
import { bandEnergies, rms, toDb } from './analysis';

const SEAM_WINDOW_MS = 40;
const POST_BLEND_WINDOW_MS = 24;

export function configSignature(config: FillConfig): string {
  return [
    config.gapStartFrame,
    config.gapEndFrame,
    config.candidateId,
    config.sourceStartFrame,
    config.crossfadeFrames,
  ].join('|');
}

export interface FillInput {
  clip: AudioClip;
  candidates: Candidate[];
  config: FillConfig;
}

export function fillGap({ clip, candidates, config }: FillInput): FillResult {
  const { samples, sampleRate } = clip;
  const { gapStartFrame, gapEndFrame, sourceStartFrame, crossfadeFrames } = config;
  const gapLength = gapEndFrame - gapStartFrame;

  const candidate = candidates.find((c) => c.id === config.candidateId);
  if (!candidate) throw new Error(`候选段 ${config.candidateId} 不存在`);
  if (sourceStartFrame + gapLength > candidate.length) {
    throw new RangeError('复制范围越过候选段边界，请前移目标起点或缩小缺口');
  }

  const output = new Float32Array(samples.length);
  output.set(samples); // 缺口之外逐帧保留，时间轴不发生任何移动

  const x = Math.min(crossfadeFrames, Math.floor(gapLength / 2));
  const sourceAbsStart = candidate.startFrame + sourceStartFrame;

  // 实际从源样段取走的范围（含渐变外延）
  const copiedSourceStart = sourceAbsStart - x;
  const copiedSourceEnd = sourceAbsStart + gapLength + x;

  // —— 缺口主体（两侧渐变之间）直接搬背景 ——
  for (let i = x; i < gapLength - x; i++) {
    output[gapStartFrame + i] = samples[sourceAbsStart + i];
  }

  // —— 左接缝：原信号淡出、背景淡入（等功率） ——
  for (let i = 0; i < x; i++) {
    const angle = (Math.PI / 2) * (i / x);
    const gainBg = Math.sin(angle);
    const gainOrig = Math.cos(angle);
    const outFrame = gapStartFrame - x + i;
    output[outFrame] =
      gainOrig * samples[outFrame] + gainBg * samples[sourceAbsStart - x + i];
  }

  // —— 右接缝：背景淡出、原信号淡入 ——
  for (let i = 0; i < x; i++) {
    const angle = (Math.PI / 2) * (i / x);
    const gainBg = Math.cos(angle);
    const gainOrig = Math.sin(angle);
    const outFrame = gapEndFrame + i;
    output[outFrame] =
      gainBg * samples[sourceAbsStart + gapLength + i] + gainOrig * samples[outFrame];
  }

  const segments: FillSegment[] = [
    {
      kind: 'blend',
      startFrame: gapStartFrame - x,
      endFrame: gapStartFrame,
      sourceStartFrame: sourceAbsStart - x,
      sourceEndFrame: sourceAbsStart,
    },
    {
      kind: 'copied',
      startFrame: gapStartFrame,
      endFrame: gapEndFrame,
      sourceStartFrame: sourceAbsStart,
      sourceEndFrame: sourceAbsStart + gapLength,
    },
    {
      kind: 'blend',
      startFrame: gapEndFrame,
      endFrame: gapEndFrame + x,
      sourceStartFrame: sourceAbsStart + gapLength,
      sourceEndFrame: sourceAbsStart + gapLength + x,
    },
  ];

  const seams = [
    measureSeam(samples, output, gapStartFrame, 'left', x, sampleRate),
    measureSeam(samples, output, gapEndFrame, 'right', x, sampleRate),
  ];
  const collisions = [
    measureCollision(clip, gapStartFrame, 'left', crossfadeFrames),
    measureCollision(clip, gapEndFrame, 'right', crossfadeFrames),
  ];

  return {
    config,
    signature: configSignature(config),
    output,
    segments,
    copiedSourceStart,
    copiedSourceEnd,
    seams,
    collisions,
  };
}

function measureSeam(
  original: Float32Array,
  output: Float32Array,
  frame: number,
  side: 'left' | 'right',
  crossfadeFrames: number,
  sampleRate: number,
): SeamMetrics {
  const win = Math.round((SEAM_WINDOW_MS / 1000) * sampleRate);
  const outsideStart = side === 'left' ? frame - win : frame;
  const fillStart = side === 'left' ? frame : frame - win;

  const outsideRms = rms(original, outsideStart, win);
  const fillRms = rms(original, fillStart, win);
  const outsideBand = bandEnergies(original, outsideStart, win, sampleRate);
  const fillBand = bandEnergies(original, fillStart, win, sampleRate);

  const postWin = Math.max(
    Math.round((POST_BLEND_WINDOW_MS / 1000) * sampleRate),
    crossfadeFrames,
  );
  const postStart = side === 'left' ? frame - postWin / 2 : frame - postWin / 2;
  const postBlendRms = rms(output, Math.round(postStart), postWin);

  const outsideRatio = 10 * Math.log10(Math.max(outsideBand.low, 1e-10) / Math.max(outsideBand.high, 1e-10));
  const fillRatio = 10 * Math.log10(Math.max(fillBand.low, 1e-10) / Math.max(fillBand.high, 1e-10));

  return {
    frame,
    side,
    outsideRms,
    fillRms,
    rmsDeltaDb: toDb(outsideRms) - toDb(fillRms),
    outsideLow: outsideBand.low,
    outsideHigh: outsideBand.high,
    fillLow: fillBand.low,
    fillHigh: fillBand.high,
    bandRatioDeltaDb: outsideRatio - fillRatio,
    postBlendRms,
  };
}

function measureCollision(
  clip: AudioClip,
  boundaryFrame: number,
  side: 'left' | 'right',
  crossfadeFrames: number,
): CollisionInfo {
  const hit: AudioClip['events'] = [];
  for (const event of clip.events) {
    if (side === 'left') {
      // 左接缝覆盖 [boundary - xf, boundary]，事件中心落在覆盖区或其半宽伸入即碰撞
      if (event.frame < boundaryFrame && event.frame + event.halfWidth > boundaryFrame - crossfadeFrames) {
        hit.push(event);
      }
    } else {
      if (event.frame >= boundaryFrame && event.frame - event.halfWidth < boundaryFrame + crossfadeFrames) {
        hit.push(event);
      }
    }
  }
  return {
    crossfadeFrames,
    crossfadeMs: Math.round((crossfadeFrames / clip.sampleRate) * 1000),
    side,
    collided: hit.length > 0,
    events: hit,
  };
}

/** 成品缓冲里每个采样帧的角色，供对照视图着色 */
export function segmentKindAtFrame(result: FillResult, frame: number): FillSegment['kind'] | null {
  for (const seg of result.segments) {
    if (frame >= seg.startFrame && frame < seg.endFrame) return seg.kind;
  }
  return null;
}
