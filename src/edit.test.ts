import { describe, expect, it } from 'vitest';
import { dragEdge, dragMove, removeWord, setLaneOverride, splitAtWord, LockedError } from './edit';
import { schedule } from './scheduler';
import type { Cue } from './types';

function cue(partial: Partial<Cue> & Pick<Cue, 'id' | 'start' | 'end'>): Cue {
  const words = [0, 1, 2].map((i) => ({
    id: `${partial.id}-w${i}`,
    text: `词${i}`,
    start: partial.start + i * 1000,
    end: partial.start + (i + 1) * 1000,
  }));
  return {
    speaker: 'A',
    sourceStart: partial.start,
    sourceEnd: partial.end,
    words,
    laneOverride: null,
    minVisibleMs: 500,
    lock: { position: false, content: false },
    ...partial,
  };
}

describe('edit — 源稿时间不可变', () => {
  it('整条拖动只改工作时间，sourceStart/sourceEnd 保持', () => {
    const cues = [cue({ id: 'c1', start: 0, end: 3000 })];
    const next = dragMove(cues, 'c1', 1500, 10000);
    expect(next[0].start).toBe(1500);
    expect(next[0].end).toBe(4500);
    expect(next[0].sourceStart).toBe(0);
    expect(next[0].sourceEnd).toBe(3000);
    // 词时间随整体平移
    expect(next[0].words[0].start).toBe(1500);
    // 原数组未被修改
    expect(cues[0].start).toBe(0);
  });

  it('拖起始边吸附到最近词边界并切掉范围外的词', () => {
    const cues = [cue({ id: 'c1', start: 0, end: 3000 })];
    const next = dragEdge(cues, 'c1', 'start', 1900); // 最近边界 2000
    expect(next[0].start).toBe(2000);
    expect(next[0].words.map((w) => w.text)).toEqual(['词2']);
    expect(next[0].sourceStart).toBe(0);
  });

  it('剪开后两句工作时间衔接，共享切点，源稿不动', () => {
    const cues = [cue({ id: 'c1', start: 0, end: 3000 })];
    const next = splitAtWord(cues, 'c1', 2, 'c1b');
    expect(next).toHaveLength(2);
    expect(next[0].end).toBe(next[1].start);
    expect(next[1].start).toBe(2000);
    expect(next[0].sourceEnd).toBe(3000);
    expect(next[1].sourceEnd).toBe(3000);
  });

  it('切词后重新调度可触发最短可见时长冲突', () => {
    const cues = [cue({ id: 'c1', start: 0, end: 3000, minVisibleMs: 2500 })];
    const trimmed = dragEdge(cues, 'c1', 'end', 2100); // 吸附到 2000，只剩 2000ms
    expect(trimmed[0].end - trimmed[0].start).toBe(2000);
    const r = schedule(trimmed, 'wide');
    const min = r.conflicts.find((c) => c.type === 'min-duration');
    expect(min).toBeDefined();
  });

  it('位置锁拒绝拖动与泳道修改，内容锁拒绝剪开切词', () => {
    const locked = cue({
      id: 'c1',
      start: 0,
      end: 3000,
      lock: { position: true, content: true },
    });
    expect(() => dragMove([locked], 'c1', 100, 9999)).toThrow(LockedError);
    expect(() => setLaneOverride([locked], 'c1', 1)).toThrow(LockedError);
    expect(() => removeWord([locked], 'c1', 'c1-w0')).toThrow(LockedError);
    expect(() => splitAtWord([locked], 'c1', 1, 'x')).toThrow(LockedError);
  });

  it('只剩一个词时不能再切', () => {
    const one = cue({ id: 'c1', start: 0, end: 1000, words: [{ id: 'w', text: '只', start: 0, end: 1000 }] });
    expect(() => removeWord([one], 'c1', 'w')).toThrow(LockedError);
  });
});
