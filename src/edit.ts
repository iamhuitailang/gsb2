import type { Cue, CueLock } from './types';
import { clamp } from './time';

/** 编辑被锁拦截时抛出，UI 直接展示 message */
export class LockedError extends Error {}

function withCue(cues: Cue[], id: string, fn: (cue: Cue) => Cue): Cue[] {
  return cues.map((c) => (c.id === id ? fn(c) : c));
}

function assertNotPositionLocked(cue: Cue): void {
  if (cue.lock.position) {
    throw new LockedError(`「${cue.id}」的位置已锁定，先解锁再调整时间或泳道`);
  }
}

function assertNotContentLocked(cue: Cue): void {
  if (cue.lock.content) {
    throw new LockedError(`「${cue.id}」的内容已锁定，先解锁再剪开或切词`);
  }
}

/**
 整条拖动：保持时长，整体平移，词时间一起平移。
 限制在 [0, duration] 内；位置锁拒绝。
 */
export function dragMove(cues: Cue[], id: string, newStart: number, duration: number): Cue[] {
  const target = cues.find((c) => c.id === id);
  if (!target) return cues;
  assertNotPositionLocked(target);

  const span = target.end - target.start;
  const start = Math.round(clamp(newStart, 0, Math.max(0, duration - span)));
  const end = start + span;
  const delta = start - target.start;

  return withCue(cues, id, (cue) => ({
    ...cue,
    start,
    end,
    words: cue.words.map((w) => ({ ...w, start: w.start + delta, end: w.end + delta })),
  }));
}

/**
 拖起止边：吸附到最近的词边界，范围外的词被切掉，至少保留一个词。
 切词后时长变化 -> 调用方重新调度即可复核最短可见时长。
 */
export function dragEdge(
  cues: Cue[],
  id: string,
  edge: 'start' | 'end',
  boundaryMs: number,
): Cue[] {
  const target = cues.find((c) => c.id === id);
  if (!target) return cues;
  assertNotPositionLocked(target);
  assertNotContentLocked(target);

  return withCue(cues, id, (cue) => {
    const boundaries = cue.words.flatMap((w) => [w.start, w.end]);
    const snapped = boundaries.reduce((best, b) =>
      Math.abs(b - boundaryMs) < Math.abs(best - boundaryMs) ? b : best,
    );

    let start = cue.start;
    let end = cue.end;
    if (edge === 'start') start = clamp(snapped, cue.words[0].start, cue.words[cue.words.length - 1].end - 1);
    else end = clamp(snapped, cue.words[0].start + 1, cue.words[cue.words.length - 1].end);
    if (end <= start) return cue;

    const words = cue.words
      .filter((w) => w.end > start && w.start < end)
      .map((w) => ({ ...w }));
    if (words.length === 0) return cue;

    return { ...cue, start, end, words };
  });
}

/** 在某个词之前剪开：前半句保留原 id，后半句为新 cue，源稿时间均不动 */
export function splitAtWord(cues: Cue[], id: string, wordIndex: number, newId: string): Cue[] {
  const target = cues.find((c) => c.id === id);
  if (!target) return cues;
  assertNotContentLocked(target);
  if (wordIndex <= 0 || wordIndex >= target.words.length) return cues;

  const splitPoint = target.words[wordIndex].start;
  const first: Cue = {
    ...target,
    words: target.words.slice(0, wordIndex).map((w) => ({ ...w })),
    end: splitPoint,
  };
  const second: Cue = {
    ...target,
    id: newId,
    words: target.words.slice(wordIndex).map((w) => ({ ...w })),
    start: splitPoint,
    end: target.end,
    laneOverride: null,
    lock: { position: false, content: false },
  };

  const idx = cues.findIndex((c) => c.id === id);
  return [...cues.slice(0, idx), first, second, ...cues.slice(idx + 1)];
}

/** 切掉一个词；只剩一个词时拒绝。切完重新收敛工作起止 */
export function removeWord(cues: Cue[], id: string, wordId: string): Cue[] {
  const target = cues.find((c) => c.id === id);
  if (!target) return cues;
  assertNotContentLocked(target);
  if (target.words.length <= 1) {
    throw new LockedError('一条字幕至少要保留一个词');
  }

  return withCue(cues, id, (cue) => {
    const words = cue.words.filter((w) => w.id !== wordId).map((w) => ({ ...w }));
    return {
      ...cue,
      words,
      start: words[0].start,
      end: words[words.length - 1].end,
    };
  });
}

export function setLaneOverride(cues: Cue[], id: string, lane: 0 | 1 | null): Cue[] {
  const target = cues.find((c) => c.id === id);
  if (!target) return cues;
  assertNotPositionLocked(target);
  return withCue(cues, id, (cue) => ({ ...cue, laneOverride: lane }));
}

export function setMinVisibleMs(cues: Cue[], id: string, ms: number): Cue[] {
  return withCue(cues, id, (cue) => ({ ...cue, minVisibleMs: Math.max(0, Math.round(ms)) }));
}

export function setLock(cues: Cue[], id: string, patch: Partial<CueLock>): Cue[] {
  return withCue(cues, id, (cue) => ({ ...cue, lock: { ...cue.lock, ...patch } }));
}

export function cueText(cue: Cue): string {
  return cue.words.map((w) => w.text).join('');
}
