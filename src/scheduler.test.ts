import { describe, expect, it } from 'vitest';
import { schedule, snapshotAt } from './scheduler';
import type { Cue } from './types';

function cue(partial: Partial<Cue> & Pick<Cue, 'id' | 'start' | 'end'>): Cue {
  return {
    speaker: 'A',
    sourceStart: partial.start,
    sourceEnd: partial.end,
    words: [],
    laneOverride: null,
    minVisibleMs: 500,
    lock: { position: false, content: false },
    ...partial,
  };
}

describe('schedule — 基础排布', () => {
  it('两条不重叠的字幕各占第 1 行', () => {
    const cues = [
      cue({ id: 'c1', start: 0, end: 1000 }),
      cue({ id: 'c2', start: 1000, end: 2000 }),
    ];
    const r = schedule(cues, 'wide');
    expect(r.conflicts).toHaveLength(0);
    expect(r.segments).toEqual([
      { cueId: 'c1', start: 0, end: 1000, lane: 0 },
      { cueId: 'c2', start: 1000, end: 2000, lane: 0 },
    ]);
  });

  it('同刻旧句结束、新句开始：半开区间内不抢行', () => {
    const cues = [
      cue({ id: 'c1', start: 0, end: 1000 }),
      cue({ id: 'c2', start: 1000, end: 2000 }),
      cue({ id: 'c3', start: 1000, end: 1500, speaker: 'B' }),
    ];
    const r = schedule(cues, 'wide');
    expect(r.conflicts).toHaveLength(0);
    // c1 在 1000ms 已释放，c2/c3 同刻入屏分到两个不同行，互不抢占
    const lanes = r.segments.filter((s) => s.start === 1000).map((s) => s.lane).sort();
    expect(lanes).toEqual([0, 1]);
  });

  it('两句同时入屏宽屏各占一行', () => {
    const cues = [
      cue({ id: 'c1', start: 0, end: 2000 }),
      cue({ id: 'c2', start: 0, end: 2000, speaker: 'B' }),
    ];
    const r = schedule(cues, 'wide');
    expect(r.conflicts).toHaveLength(0);
    expect(new Set(r.segments.map((s) => s.lane))).toEqual(new Set([0, 1]));
  });
});

describe('schedule — 推迟与挤掉', () => {
  it('三句同刻、两行容量：第三句推迟，并给出补显时刻', () => {
    const cues = [
      cue({ id: 'c1', start: 0, end: 3000 }),
      cue({ id: 'c2', start: 0, end: 5000, speaker: 'B' }),
      cue({ id: 'c3', start: 1000, end: 6000 }),
    ];
    const r = schedule(cues, 'wide');
    const deferred = r.conflicts.find((c) => c.type === 'deferred' && c.cueId === 'c3');
    expect(deferred).toBeDefined();
    expect(deferred!.at).toBe(1000);
    expect(deferred!.nextFreeAt).toBe(3000);
    const seg = r.segments.find((s) => s.cueId === 'c3')!;
    expect(seg.start).toBe(3000); // 实际补显时间
  });

  it('等待期间已到结束时间 -> 整条挤掉，无补显机会', () => {
    const cues = [
      cue({ id: 'c1', start: 0, end: 4000 }),
      cue({ id: 'c2', start: 0, end: 4000, speaker: 'B' }),
      cue({ id: 'c3', start: 1000, end: 3000 }),
    ];
    const r = schedule(cues, 'wide');
    const dropped = r.conflicts.find((c) => c.type === 'dropped' && c.cueId === 'c3');
    expect(dropped).toBeDefined();
    expect(dropped!.nextFreeAt).toBeNull();
    expect(r.segments.find((s) => s.cueId === 'c3')).toBeUndefined();
  });

  it('窄屏一行：重叠句全部串行，第二句推迟', () => {
    const cues = [
      cue({ id: 'c1', start: 0, end: 2000 }),
      cue({ id: 'c2', start: 1000, end: 3000, speaker: 'B' }),
    ];
    const r = schedule(cues, 'narrow');
    expect(r.laneCount).toBe(1);
    const deferred = r.conflicts.find((c) => c.type === 'deferred');
    expect(deferred?.cueId).toBe('c2');
    expect(r.segments.find((s) => s.cueId === 'c2')!.start).toBe(2000);
  });
});

describe('schedule — 手工泳道与抢行', () => {
  it('固定泳道被占：报告 collision，但有空行时自动避让', () => {
    const cues = [
      cue({ id: 'c1', start: 0, end: 3000, laneOverride: 0 }),
      cue({ id: 'c2', start: 0, end: 3000, speaker: 'B', laneOverride: 0 }),
    ];
    const r = schedule(cues, 'wide');
    const collision = r.conflicts.find((c) => c.type === 'collision');
    expect(collision?.cueId).toBe('c2');
    expect(collision?.blockerCueIds).toEqual(['c1']);
    expect(collision?.nextFreeAt).toBe(3000);
    // c2 被避让到第 2 行，仍然可见
    expect(r.segments.find((s) => s.cueId === 'c2')!.lane).toBe(1);
  });

  it('窄屏固定第 2 行被夹到第 1 行，占用时排队', () => {
    const cues = [
      cue({ id: 'c1', start: 0, end: 2000 }),
      cue({ id: 'c2', start: 0, end: 3000, speaker: 'B', laneOverride: 1 }),
    ];
    const r = schedule(cues, 'narrow');
    expect(r.segments.find((s) => s.cueId === 'c2')!.lane).toBe(0);
    expect(r.conflicts.some((c) => c.type === 'deferred')).toBe(true);
  });
});

describe('schedule — 最短可见时长', () => {
  it('推迟后实际可见时长低于阈值 -> min-duration 冲突', () => {
    const cues = [
      cue({ id: 'c1', start: 0, end: 4000 }),
      cue({ id: 'c2', start: 0, end: 4000, speaker: 'B' }),
      cue({ id: 'c3', start: 1000, end: 4500, minVisibleMs: 1000 }),
    ];
    const r = schedule(cues, 'wide');
    // c3 在 4000 才补显，只剩 500ms
    const min = r.conflicts.find((c) => c.type === 'min-duration' && c.cueId === 'c3');
    expect(min?.actualMs).toBe(500);
  });

  it('正常排布满足阈值时不报告', () => {
    const cues = [cue({ id: 'c1', start: 0, end: 2000, minVisibleMs: 1000 })];
    const r = schedule(cues, 'wide');
    expect(r.conflicts).toHaveLength(0);
  });
});

describe('snapshotAt — 预览状态', () => {
  it('排队中的字幕带 nextFreeAt，已过结束仍不可见则为 null', () => {
    const cues = [
      cue({ id: 'c1', start: 0, end: 4000 }),
      cue({ id: 'c2', start: 0, end: 4000, speaker: 'B' }),
      cue({ id: 'c3', start: 1000, end: 6000 }),
    ];
    const r = schedule(cues, 'wide');
    const snap = snapshotAt(cues, r, 2000);
    expect(snap.visible).toHaveLength(2);
    const waiting = snap.waiting.find((w) => w.cue.id === 'c3');
    expect(waiting?.nextFreeAt).toBe(4000);
  });

  it('不修改输入的 cue（源稿时间保护由调度层保证只读）', () => {
    const cues = [
      cue({ id: 'c1', start: 0, end: 2000, sourceStart: 0, sourceEnd: 2000 }),
      cue({ id: 'c2', start: 1000, end: 3000, sourceStart: 1000, sourceEnd: 3000 }),
    ];
    const snapshot = JSON.parse(JSON.stringify(cues));
    schedule(cues, 'narrow');
    expect(cues).toEqual(snapshot);
  });
});
