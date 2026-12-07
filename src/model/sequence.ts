/** 手工接续顺序的校验：漏片、重复加入、顺序颠倒。 */
import { Fragment, PaperDocument, SequenceEntry, SequenceIssue } from './types';

export function validateSequence(doc: PaperDocument): SequenceIssue[] {
  const issues: SequenceIssue[] = [];
  const segIds = doc.segments.map((s) => s.id);

  for (const segmentId of segIds) {
    const entries = doc.sequence
      .map((e, i): [SequenceEntry, number] => [e, i])
      .filter(([e]) => e.segmentId === segmentId);

    const expected = doc.fragments
      .filter((f) => f.contents.some((c) => c.segmentId === segmentId))
      .map((f) => f.contents.find((c) => c.segmentId === segmentId)!.ordinal)
      .sort((a, b) => a - b);

    if (expected.length === 0) continue;

    if (entries.length === 0) {
      issues.push({
        level: 'warn',
        kind: 'empty',
        segmentId,
        message: `段「${segmentId}」还没有加入任何碎片`,
        entryIndices: [],
      });
      continue;
    }

    // 重复：同一碎片被加了多次。
    const seen = new Map<string, number[]>();
    entries.forEach(([e, i]) => {
      const arr = seen.get(e.fragmentId) ?? [];
      arr.push(i);
      seen.set(e.fragmentId, arr);
    });
    for (const [fragId, indices] of seen) {
      if (indices.length > 1) {
        issues.push({
          level: 'error',
          kind: 'duplicate',
          segmentId,
          message: `碎片 ${fragId} 在段「${segmentId}」中被重复加入 ${indices.length} 次`,
          entryIndices: indices,
        });
      }
    }

    // 漏片：期望编号里缺失的中间段。
    const ordinals = entries.map(([e]) => e.ordinal);
    const present = new Set(ordinals);
    const missing = expected.filter((o) => !present.has(o));
    if (missing.length > 0) {
      issues.push({
        level: 'error',
        kind: 'gap',
        segmentId,
        message: `段「${segmentId}」漏了第 ${missing.join('、')} 号碎片`,
        entryIndices: entries.map(([, i]) => i),
      });
    }

    // 顺序：接续条目里的编号应当递增（允许只排了一部分）。
    for (let k = 1; k < entries.length; k++) {
      if (entries[k][0].ordinal <= entries[k - 1][0].ordinal) {
        issues.push({
          level: 'error',
          kind: 'order',
          segmentId,
          message: `段「${segmentId}」第 ${k + 1} 个接续位置编号未递增（${entries[k - 1][0].ordinal} → ${entries[k][0].ordinal}）`,
          entryIndices: [entries[k - 1][1], entries[k][1]],
        });
      }
    }
  }

  return issues;
}

/** 按当前接续顺序拼出每段的文字，存疑字加标注。 */
export function reconstructText(
  doc: PaperDocument,
): { segmentId: string; text: string; hasDoubt: boolean }[] {
  return doc.segments.map((seg) => {
    const fragById = new Map<string, Fragment>(doc.fragments.map((f) => [f.id, f]));
    let out = '';
    let hasDoubt = false;
    for (const entry of doc.sequence.filter((e) => e.segmentId === seg.id)) {
      const f = fragById.get(entry.fragmentId);
      if (!f) continue;
      const content = f.contents.find((c) => c.segmentId === seg.id);
      if (!content) continue;
      for (const cell of content.cells) {
        out += cell.char;
        if (cell.doubtful) hasDoubt = true;
      }
    }
    return { segmentId: seg.id, text: out, hasDoubt };
  });
}
