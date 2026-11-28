import { Beat, FRAME_MS } from './timeline';

export interface BeatCheck {
  index: number;
  recMs: number; // 应该出现的位置(成片时间线)
  audioOnsetMs: number | null; // 导出文件里实测到的声音起点
  videoFlashMs: number | null; // 画面上第一次闪这一拍的位置
  avErrMs: number | null; // 声画误差
  ok: boolean;
}

export interface VerifyResult {
  audioDurationMs: number; // 导出文件解码出的音频时长
  onsetsMs: number[]; // 实测到的全部报拍起点
  extraOnsets: number; // 计划外的响声(应为 0,可发现重播)
  missingBeats: number; // 该有却没响的拍(应为 0)
  beatChecks: BeatCheck[];
  maxAbsAvErrMs: number;
  frameBudgetMs: number;
  pass: boolean;
}

/** 直接按采样点过阈检测报拍起点(采样级精度) */
export function findOnsets(data: Float32Array, sampleRate: number): number[] {
  let peak = 0;
  for (let i = 0; i < data.length; i++) {
    const a = Math.abs(data[i]);
    if (a > peak) peak = a;
  }
  const thr = peak * 0.2;
  const refractory = Math.round(0.2 * sampleRate);
  const onsets: number[] = [];
  let nextAllowed = 0;
  for (let i = 0; i < data.length; i++) {
    if (i >= nextAllowed && Math.abs(data[i]) >= thr) {
      onsets.push((i / sampleRate) * 1000);
      nextAllowed = i + refractory;
    }
  }
  return onsets;
}

/**
 * 核对导出的成片:
 *  - 解码真实文件找报拍起点,和"应该留下的拍"逐一对上;
 *  - 声画误差 = 实测声音起点 − 画面第一次闪这一拍的成片时刻,要求 ≤ 一个目标帧间隔;
 *  - 多数/漏数响声直接判失败(可发现音频重播或丢失)。
 */
export async function verifyExport(
  blob: Blob,
  beats: Beat[],
  videoBeatRecMs: Map<number, number>,
): Promise<VerifyResult> {
  const ac = new AudioContext();
  let decoded: AudioBuffer;
  try {
    decoded = await ac.decodeAudioData(await blob.arrayBuffer());
  } finally {
    void ac.close();
  }
  const onsetsMs = findOnsets(decoded.getChannelData(0), decoded.sampleRate);

  const kept = beats.filter((b) => b.kept);
  const beatChecks: BeatCheck[] = [];
  let maxAbsAvErrMs = 0;
  let missing = 0;
  kept.forEach((b, i) => {
    const onset = onsetsMs[i] ?? null;
    const videoFlash = videoBeatRecMs.get(b.index) ?? null;
    const avErr = onset !== null && videoFlash !== null ? onset - videoFlash : null;
    if (avErr !== null) maxAbsAvErrMs = Math.max(maxAbsAvErrMs, Math.abs(avErr));
    if (onset === null) missing++;
    beatChecks.push({
      index: b.index,
      recMs: b.recMs!,
      audioOnsetMs: onset,
      videoFlashMs: videoFlash,
      avErrMs: avErr,
      ok: avErr !== null && Math.abs(avErr) <= FRAME_MS,
    });
  });
  const extraOnsets = Math.max(0, onsetsMs.length - kept.length);
  missing += Math.max(0, kept.length - onsetsMs.length);

  const pass = extraOnsets === 0 && missing === 0 && maxAbsAvErrMs <= FRAME_MS;
  return {
    audioDurationMs: decoded.duration * 1000,
    onsetsMs,
    extraOnsets,
    missingBeats: missing,
    beatChecks,
    maxAbsAvErrMs,
    frameBudgetMs: FRAME_MS,
    pass,
  };
}
