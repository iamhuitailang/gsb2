/**
 * 校验小样验证：在“固定 1kHz 底声 + 脉冲”的小样上执行同样的填补，
 * 用客观指标确认：
 *   1. 缺口被填满（缺口内不再是静音/断电）；
 *   2. 缺口之外样点逐帧不变（原脉冲仍在原时刻）；
 *   3. 脉冲中心幅度保持；
 *   4. 接缝无爆音（逐帧差分不出现异常尖峰）。
 */
import { AudioClip, Candidate, FillConfig } from './types';
import { fillGap } from './fill';
import { rms, toDb } from './analysis';

export interface VerificationCheck {
  id: string;
  label: string;
  pass: boolean;
  detail: string;
}

export interface VerificationReport {
  config: FillConfig;
  checks: VerificationCheck[];
  allPassed: boolean;
  /** 各脉冲填补前后的中心幅度（线性） */
  pulseAmplitudes: { frame: number; before: number; after: number; driftMs: number }[];
  gapRmsBefore: number;
  gapRmsAfter: number;
  maxDiffOutside: number;
}

export interface VerifyInput {
  clip: AudioClip;
  candidates: Candidate[];
  config: FillConfig;
}

export function verifyFill({ clip, candidates, config }: VerifyInput): VerificationReport {
  const original = clip.samples;
  const result = fillGap({ clip, candidates, config });
  const output = result.output;
  const { gapStartFrame, gapEndFrame } = config;
  const sr = clip.sampleRate;

  // 缺口内外的响度
  const gapLen = gapEndFrame - gapStartFrame;
  const gapRmsBefore = rms(original, gapStartFrame, gapLen);
  const gapRmsAfter = rms(output, gapStartFrame, gapLen);

  // 缺口之外逐帧比对
  let maxDiffOutside = 0;
  for (let i = 0; i < original.length; i++) {
    if (i >= gapStartFrame - config.crossfadeFrames && i < gapEndFrame + config.crossfadeFrames) continue;
    maxDiffOutside = Math.max(maxDiffOutside, Math.abs(original[i] - output[i]));
  }

  // 脉冲定位：分别在原信号与成品的脉冲中心 ±2ms 窗口内找 argmax，
  // 比较两个 argmax 的相对位移（Hann 脉冲本身可能不对称，不能拿登记中心当基准）。
  const pulseAmplitudes = clip.events
    .filter((e) => e.kind === 'pulse')
    .map((e) => {
      const tolerance = Math.round(0.002 * sr);
      let before = 0;
      let after = 0;
      let argmaxOrig = 0;
      let argmaxOut = 0;
      for (let d = -tolerance; d <= tolerance; d++) {
        const f = e.frame + d;
        if (f < 0 || f >= original.length) continue;
        const o = Math.abs(original[f]);
        if (o > before) {
          before = o;
          argmaxOrig = d;
        }
        const a = Math.abs(output[f]);
        if (a > after) {
          after = a;
          argmaxOut = d;
        }
      }
      const drift = argmaxOut - argmaxOrig;
      return { frame: e.frame, before, after, driftMs: (drift / sr) * 1000 };
    });

  // 接缝爆音检查：输出在接缝外的最大逐帧差分 vs 原信号的最大差分
  const diffs: { frame: number; value: number }[] = [];
  let baselineMaxDiff = 0;
  for (let i = 1; i < output.length; i++) {
    const d = Math.abs(output[i] - output[i - 1]);
    if (i < gapStartFrame - config.crossfadeFrames || i >= gapEndFrame + config.crossfadeFrames) {
      baselineMaxDiff = Math.max(baselineMaxDiff, d);
    } else {
      diffs.push({ frame: i, value: d });
    }
  }
  const seamMaxDiff = diffs.length ? Math.max(...diffs.map((d) => d.value)) : 0;

  // 缺口内底声连续性：填补后缺口 RMS 与相邻等长参考窗口处于同一量级（±3dB），
  // 且不出现断电式静音（绝对下限）。
  const referenceRms = rms(original, Math.max(0, gapStartFrame - gapLen), gapLen);
  const continuityRatio = gapRmsAfter / Math.max(referenceRms, 1e-7);
  const continuityDb = 20 * Math.log10(Math.max(continuityRatio, 1e-7));

  const checks: VerificationCheck[] = [
    {
      id: 'gap-filled',
      label: '缺口已填满且底声连续（无断电式静音）',
      pass: gapRmsAfter > 0.02 && Math.abs(continuityDb) < 3,
      detail: `缺口 RMS ${toDb(gapRmsBefore).toFixed(1)} dB → ${toDb(gapRmsAfter).toFixed(1)} dB，相对相邻底声 ${continuityDb >= 0 ? '+' : ''}${continuityDb.toFixed(1)} dB`,
    },
    {
      id: 'outside-unchanged',
      label: '缺口之外样点逐帧不变（声音不随剪切移动）',
      pass: maxDiffOutside < 1e-9,
      detail: `渐变窗口外最大样点差 ${maxDiffOutside.toExponential(2)}`,
    },
    {
      id: 'pulses-anchored',
      label: '原脉冲仍在原时刻且幅度保持',
      pass:
        pulseAmplitudes.every((p) => Math.abs(p.driftMs) < 0.5 && Math.abs(p.after - p.before) / p.before < 0.02),
      detail: pulseAmplitudes
        .map(
          (p) =>
            `@${(p.frame / sr).toFixed(3)}s 漂移 ${p.driftMs.toFixed(2)} ms，幅度 ${p.before.toFixed(3)}→${p.after.toFixed(3)}`,
        )
        .join('；'),
    },
    {
      id: 'no-click',
      label: '接缝无爆音',
      pass: seamMaxDiff <= baselineMaxDiff * 2.5,
      detail: `接缝区最大逐帧差 ${seamMaxDiff.toFixed(4)}，原信号基准 ${baselineMaxDiff.toFixed(4)}`,
    },
  ];

  return {
    config,
    checks,
    allPassed: checks.every((c) => c.pass),
    pulseAmplitudes,
    gapRmsBefore,
    gapRmsAfter,
    maxDiffOutside,
  };
}
