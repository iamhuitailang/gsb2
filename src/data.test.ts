import { describe, expect, it } from 'vitest';
import { VERSION_A, VERSION_B, BOOKMARKS } from './data';
import { schedule } from './scheduler';
import { diffVersions } from './diff';
import { cueText } from './edit';

describe('虚构小样', () => {
  it('每个书签点都落在时间轴范围内', () => {
    for (const mark of BOOKMARKS) {
      expect(mark.at).toBeGreaterThanOrEqual(0);
      expect(mark.at).toBeLessThan(VERSION_A.duration);
    }
  });

  it('三句同刻（26500ms）宽屏两行：第三句被推迟，补显时刻为 27000', () => {
    const r = schedule(VERSION_A.cues, 'wide');
    const deferred = r.conflicts.find((c) => c.type === 'deferred');
    expect(deferred).toBeDefined();
    expect(deferred!.at).toBe(26500);
    expect(deferred!.nextFreeAt).toBe(27000);
  });

  it('同一段三句在窄屏被串行处理，至少一条推迟或挤掉', () => {
    const r = schedule(VERSION_A.cues, 'narrow');
    expect(r.laneCount).toBe(1);
    expect(r.conflicts.some((c) => c.type === 'deferred' || c.type === 'dropped')).toBe(true);
  });

  it('版本 B 含抢行（手工泳道冲突）', () => {
    const r = schedule(VERSION_B.cues, 'wide');
    expect(r.conflicts.some((c) => c.type === 'collision')).toBe(true);
  });

  it('版本对比能找出 B 剪开后相对 A 的漏字', () => {
    const ra = schedule(VERSION_A.cues, 'wide');
    const rb = schedule(VERSION_B.cues, 'wide');
    const findings = diffVersions(VERSION_A, ra, VERSION_B, rb);
    // c8 在 B 被切掉头两个词
    const missing = findings.filter((f) => f.type === 'missing-word');
    expect(missing.length).toBeGreaterThan(0);
  });

  it('两个版本都保留源稿时间字段', () => {
    for (const cue of [...VERSION_A.cues, ...VERSION_B.cues]) {
      expect(cue.sourceEnd).toBeGreaterThan(cue.sourceStart);
      expect(cueText(cue).length).toBeGreaterThan(0);
    }
  });
});
