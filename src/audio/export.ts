/**
 * 导出：
 * - 16-bit PCM WAV 编码（单声道）；
 * - 接缝与分段元数据 JSON（接缝帧、分段帧范围、源样段帧范围、配置签名）；
 * - 各段样点导出：每段抽稀后的样点 CSV / 或完整 Float32 二进制。
 */
import { FillResult } from './types';

export function encodeWav(samples: Float32Array, sampleRate: number): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // 单声道
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, samples.length * 2, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

export interface ExportMeta {
  sampleRate: number;
  totalFrames: number;
  config: FillResult['config'];
  signature: string;
  copiedSource: { startFrame: number; endFrame: number };
  seams: {
    frame: number;
    timeMs: number;
    side: 'left' | 'right';
    rmsDeltaDb: number;
    bandRatioDeltaDb: number;
    postBlendRms: number;
  }[];
  segments: {
    kind: 'original' | 'copied' | 'blend';
    startFrame: number;
    endFrame: number;
    startMs: number;
    endMs: number;
    sourceStartFrame?: number;
    sourceEndFrame?: number;
  }[];
}

export function buildExportMeta(result: FillResult, sampleRate: number): ExportMeta {
  return {
    sampleRate,
    totalFrames: result.output.length,
    config: result.config,
    signature: result.signature,
    copiedSource: { startFrame: result.copiedSourceStart, endFrame: result.copiedSourceEnd },
    seams: result.seams.map((s) => ({
      frame: s.frame,
      timeMs: (s.frame / sampleRate) * 1000,
      side: s.side,
      rmsDeltaDb: s.rmsDeltaDb,
      bandRatioDeltaDb: s.bandRatioDeltaDb,
      postBlendRms: s.postBlendRms,
    })),
    segments: result.segments.map((seg) => ({
      kind: seg.kind,
      startFrame: seg.startFrame,
      endFrame: seg.endFrame,
      startMs: (seg.startFrame / sampleRate) * 1000,
      endMs: (seg.endFrame / sampleRate) * 1000,
      sourceStartFrame: seg.sourceStartFrame,
      sourceEndFrame: seg.sourceEndFrame,
    })),
  };
}

/**
 * 各段样点 CSV：列 = frame, timeMs, original, filled, segmentKind。
 * step 控制抽稀步长（默认每个样点都写；大文件请传 step>1）。
 */
export function buildSegmentSamplesCsv(
  original: Float32Array,
  result: FillResult,
  sampleRate: number,
  step = 1,
): string {
  const lines = ['frame,timeMs,original,filled,segmentKind'];
  const kindAt = (frame: number) => {
    for (const seg of result.segments) {
      if (frame >= seg.startFrame && frame < seg.endFrame) return seg.kind;
    }
    return 'original';
  };
  for (let i = 0; i < result.output.length; i += step) {
    lines.push(
      `${i},${((i / sampleRate) * 1000).toFixed(3)},${original[i].toFixed(6)},${result.output[i].toFixed(6)},${kindAt(i)}`,
    );
  }
  return lines.join('\n');
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadText(text: string, filename: string, mime = 'application/json'): void {
  downloadBlob(new Blob([text], { type: `${mime};charset=utf-8` }), filename);
}
