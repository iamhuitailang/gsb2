import type { Cue, DiffFinding, ScheduleResult, SubtitleVersion, VisibleSegment } from './types';
import { cueText } from './edit';

function visibleAt(segments: VisibleSegment[], t: number): VisibleSegment | undefined {
  return segments.find((s) => s.start <= t && t < s.end);
}

function cueById(version: SubtitleVersion): Map<string, Cue> {
  return new Map(version.cues.map((c) => [c.id, c]));
}

/**
 对比两个版本，全部按*实际可见的时间*判定：
 - missing-word：某词在本版本排布里落在没有可见片段的时刻（被挤掉/推迟错过/切词删除）
 - cover：同 id 字幕在一版可见、另一版同刻被别人占行遮挡
 */
export function diffVersions(
  base: SubtitleVersion,
  baseSched: ScheduleResult,
  other: SubtitleVersion,
  otherSched: ScheduleResult,
): DiffFinding[] {
  const findings: DiffFinding[] = [];
  const baseMap = cueById(base);
  const otherMap = cueById(other);

  // 1) 漏字：以两个版本出现过的 cue id 并集为准
  const ids = new Set<string>([...baseMap.keys(), ...otherMap.keys()]);
  for (const id of ids) {
    const cb = baseMap.get(id);
    const co = otherMap.get(id);

    if (cb && co && cueText(cb) !== cueText(co)) {
      // 文本被切过：找出另一版有、本版没有的词
      const baseWords = new Map(cb.words.map((w) => [w.text, w]));
      for (const w of co.words) {
        if (!baseWords.has(w.text) && !cb.words.some((x) => x.text === w.text)) {
          findings.push({
            type: 'missing-word',
            cueId: id,
            at: w.start,
            inVersion: base.id,
            message: `「${cueText(co)}」在 ${base.label} 漏了词「${w.text}」（${Math.round(w.start)}ms 处）`,
          });
        }
      }
    }

    // 本版存在的词，按本版实际可见性检查
    for (const [version, cue, sched] of [
      [base, cb, baseSched],
      [other, co, otherSched],
    ] as const) {
      if (!cue) continue;
      const ownSegs = sched.segments.filter((s) => s.cueId === id);
      for (const word of cue.words) {
        const shown = ownSegs.some((s) => s.start <= word.start && word.start < s.end);
        if (!shown) {
          findings.push({
            type: 'missing-word',
            cueId: id,
            at: word.start,
            inVersion: version.id,
            message: `词「${word.text}」在 ${version.label} 排布中没有任何可见时刻（${Math.round(word.start)}ms）`,
          });
        }
      }
    }
  }

  // 2) 遮挡：同 id 同刻，一版有自己的可见片段、另一版此刻被别的 cue 占着
  for (const id of ids) {
    const sb = baseSched.segments.find((s) => s.cueId === id);
    const so = otherSched.segments.find((s) => s.cueId === id);
    if (!sb || !so) continue;

    // base 可见、other 同刻被挡
    for (const seg of [sb, so]) {
      const isBase = seg === sb;
      const targetVersion = isBase ? other : base;
      const targetSched = isBase ? otherSched : baseSched;
      const sourceVersion = isBase ? base : other;
      const blocker = visibleAt(targetSched.segments, seg.start);
      if (blocker && blocker.cueId !== id) {
        findings.push({
          type: 'cover',
          cueId: id,
          blockerCueId: blocker.cueId,
          at: seg.start,
          inVersion: targetVersion.id,
          message: `${Math.round(seg.start)}ms 处「${id}」在 ${sourceVersion.label} 正常上屏，在 ${targetVersion.label} 被「${blocker.cueId}」盖住`,
        });
      }
    }
  }

  findings.sort((a, b) => a.at - b.at);
  return findings;
}
