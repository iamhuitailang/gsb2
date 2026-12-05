import { describe, expect, it } from 'vitest';
import { buildCandidates, buildMainClip, buildVerificationClip, MAIN_PLAN } from '../src/audio/synthesis';
import { analyzeCandidate, detectEvents, rms, toDb } from '../src/audio/analysis';
import { fillGap, configSignature } from '../src/audio/fill';
import { verifyFill } from '../src/audio/verification';
import { encodeWav, buildExportMeta, buildSegmentSamplesCsv } from '../src/audio/export';
import { FillConfig } from '../src/audio/types';

const sr = 22050;

function mainConfig(overrides: Partial<FillConfig> = {}): FillConfig {
  return {
    gapStartFrame: Math.round(3.6 * sr),
    gapEndFrame: Math.round(3.92 * sr),
    candidateId: 'A',
    sourceStartFrame: Math.round(0.2 * sr),
    crossfadeFrames: Math.round(0.032 * sr),
    ...overrides,
  };
}

describe('合成确定性', () => {
  it('同种子两次合成逐样点相同', () => {
    const a = buildMainClip(123);
    const b = buildMainClip(123);
    expect(a.samples).not.toBe(b.samples);
    expect(Array.from(a.samples)).toEqual(Array.from(b.samples));
  });

  it('不同种子产生不同噪声', () => {
    const a = buildMainClip(1);
    const b = buildMainClip(2);
    let diff = 0;
    for (let i = 0; i < a.samples.length; i++) if (Math.abs(a.samples[i] - b.samples[i]) > 1e-8) diff++;
    expect(diff).toBeGreaterThan(a.samples.length * 0.5);
  });

  it('所有脉冲与隐藏事件都在合成结果里登记', () => {
    const clip = buildMainClip();
    expect(clip.events.filter((e) => e.kind === 'pulse')).toHaveLength(MAIN_PLAN.pulseTimesS.length);
    expect(clip.events.filter((e) => e.kind === 'hidden')).toHaveLength(1);
    expect(clip.samples.length).toBe(8 * sr);
    let maxAbs = 0;
    for (let i = 0; i < clip.samples.length; i++) maxAbs = Math.max(maxAbs, Math.abs(clip.samples[i]));
    expect(maxAbs).toBeLessThan(1);
  });
});

describe('候选段事件检测', () => {
  it('候选段 A 干净、B 检出隐藏事件', () => {
    const clip = buildMainClip();
    const candidates = buildCandidates(clip);
    const reports = candidates.map((c) => {
      const local = clip.samples.subarray(c.startFrame, c.startFrame + c.length);
      return analyzeCandidate(c.id, local, sr, c.events);
    });
    const a = reports.find((r) => r.candidateId === 'A')!;
    const b = reports.find((r) => r.candidateId === 'B')!;
    expect(a.recommendation).toBe('clean');
    expect(a.hasEvents).toBe(false);
    expect(b.recommendation).toBe('contaminated');
    expect(b.detected.some((d) => d.knownKind === 'hidden')).toBe(true);
  });

  it('检测对脉冲也能触发', () => {
    const clip = buildMainClip();
    const pulse = clip.events.find((e) => e.kind === 'pulse')!;
    const start = Math.max(0, pulse.frame - Math.round(0.3 * sr));
    const local = clip.samples.subarray(start, start + Math.round(0.6 * sr));
    const detected = detectEvents(local, sr, [{ ...pulse, frame: pulse.frame - start }]);
    expect(detected.length).toBeGreaterThan(0);
  });
});

describe('缺口填补', () => {
  it('缺口之外样点逐帧不变（声音不随剪切移动）', () => {
    const clip = buildMainClip();
    const candidates = buildCandidates(clip);
    const config = mainConfig();
    const result = fillGap({ clip, candidates, config });
    const xf = config.crossfadeFrames;
    for (let i = 0; i < clip.samples.length; i++) {
      if (i >= config.gapStartFrame - xf && i < config.gapEndFrame + xf) continue;
      expect(result.output[i]).toBe(clip.samples[i]);
    }
  });

  it('缺口被背景填满，缺口 RMS 显著高于静音', () => {
    const clip = buildMainClip();
    const candidates = buildCandidates(clip);
    const config = mainConfig();
    const result = fillGap({ clip, candidates, config });
    const gapLen = config.gapEndFrame - config.gapStartFrame;
    const filledRms = rms(result.output, config.gapStartFrame, gapLen);
    expect(filledRms).toBeGreaterThan(0.02);
    expect(toDb(filledRms)).toBeGreaterThan(-32);
  });

  it('分段标注覆盖整个缺口且不越界', () => {
    const clip = buildMainClip();
    const candidates = buildCandidates(clip);
    const result = fillGap({ clip, candidates, config: mainConfig() });
    const covered = result.segments.map((s) => s.endFrame - s.startFrame).reduce((a, b) => a + b, 0);
    const xf = mainConfig().crossfadeFrames;
    const gapLen = mainConfig().gapEndFrame - mainConfig().gapStartFrame;
    expect(covered).toBe(gapLen + 2 * xf);
    for (const seg of result.segments) {
      expect(seg.startFrame).toBeGreaterThanOrEqual(0);
      expect(seg.endFrame).toBeLessThanOrEqual(clip.samples.length);
    }
    expect(result.segments.map((s) => s.kind)).toEqual(['blend', 'copied', 'blend']);
  });

  it('复制起点越界抛 RangeError', () => {
    const clip = buildMainClip();
    const candidates = buildCandidates(clip);
    const config = mainConfig({ sourceStartFrame: candidates[0].length - 10 });
    expect(() => fillGap({ clip, candidates, config })).toThrow(RangeError);
  });

  it('长渐变在右接缝碰撞 4.15s 脉冲，短渐变不碰撞', () => {
    const clip = buildMainClip();
    const candidates = buildCandidates(clip);
    const short = fillGap({ clip, candidates, config: mainConfig({ crossfadeFrames: Math.round(0.008 * sr) }) });
    const long = fillGap({ clip, candidates, config: mainConfig({ crossfadeFrames: Math.round(0.16 * sr) }) });
    expect(short.collisions.every((c) => !c.collided)).toBe(true);
    const rightLong = long.collisions.find((c) => c.side === 'right')!;
    expect(rightLong.collided).toBe(true);
    expect(rightLong.events.some((e) => Math.abs(e.frame / sr - 4.05) < 0.02)).toBe(true);
  });

  it('配置签名随任一参数变化', () => {
    const base = mainConfig();
    expect(configSignature(base)).toBe(configSignature({ ...base }));
    expect(configSignature(base)).not.toBe(configSignature({ ...base, sourceStartFrame: base.sourceStartFrame + 100 }));
    expect(configSignature(base)).not.toBe(configSignature({ ...base, candidateId: 'B' }));
    expect(configSignature(base)).not.toBe(configSignature({ ...base, crossfadeFrames: base.crossfadeFrames * 2 }));
  });

  it('接缝指标数值有限且结构完整', () => {
    const clip = buildMainClip();
    const candidates = buildCandidates(clip);
    const result = fillGap({ clip, candidates, config: mainConfig() });
    expect(result.seams).toHaveLength(2);
    for (const seam of result.seams) {
      for (const value of [seam.rmsDeltaDb, seam.bandRatioDeltaDb, seam.postBlendRms, seam.outsideRms, seam.fillRms]) {
        expect(Number.isFinite(value)).toBe(true);
      }
    }
  });
});

describe('1kHz 小样客观校验', () => {
  it('全部检查通过：缺口填满、外部不变、脉冲原位、无爆音', () => {
    const clip = buildVerificationClip();
    const candidates = [
      {
        id: 'A' as const,
        startFrame: 0,
        length: Math.round(1.2 * sr),
        events: clip.events.filter((e) => e.frame < 1.2 * sr).map((e) => ({ ...e })),
      },
    ];
    const config: FillConfig = {
      gapStartFrame: Math.round(1.8 * sr),
      gapEndFrame: Math.round(2.12 * sr),
      candidateId: 'A',
      sourceStartFrame: Math.round(0.1 * sr),
      crossfadeFrames: Math.round(0.032 * sr),
    };
    const report = verifyFill({ clip, candidates, config });
    for (const check of report.checks) {
      expect(check.pass, `${check.label}: ${check.detail}`).toBe(true);
    }
    expect(report.allPassed).toBe(true);
    // 两个脉冲都还在原时刻
    expect(report.pulseAmplitudes).toHaveLength(2);
    expect(report.pulseAmplitudes.every((p) => Math.abs(p.driftMs) < 0.5)).toBe(true);
  });
});

describe('导出', () => {
  it('WAV 头正确且长度匹配 16-bit 单声道', () => {
    const clip = buildMainClip();
    const candidates = buildCandidates(clip);
    const result = fillGap({ clip, candidates, config: mainConfig() });
    const blob = encodeWav(result.output, sr);
    expect(blob.type).toBe('audio/wav');
    expect(blob.size).toBe(44 + result.output.length * 2);
  });

  it('元数据包含接缝位置与三类分段', () => {
    const clip = buildMainClip();
    const candidates = buildCandidates(clip);
    const result = fillGap({ clip, candidates, config: mainConfig() });
    const meta = buildExportMeta(result, sr);
    expect(meta.seams).toHaveLength(2);
    expect(meta.segments.map((s) => s.kind)).toEqual(['blend', 'copied', 'blend']);
    expect(meta.copiedSource.endFrame).toBeGreaterThan(meta.copiedSource.startFrame);
  });

  it('CSV 抽稀步长生效且含表头', () => {
    const clip = buildMainClip();
    const candidates = buildCandidates(clip);
    const result = fillGap({ clip, candidates, config: mainConfig() });
    const csv = buildSegmentSamplesCsv(clip.samples, result, sr, 100);
    const lines = csv.split('\n');
    expect(lines[0]).toBe('frame,timeMs,original,filled,segmentKind');
    expect(lines.length).toBe(Math.ceil(result.output.length / 100) + 1);
    expect(lines[1].split(',').length).toBe(5);
  });
});
