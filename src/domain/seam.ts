import type { AppState, CellHit, Marker, SeamDecision, SeamGroup } from './types';

export type { SeamDecision } from './types';

/** 判定选项的中文标签与说明，页面和导出共用同一套措辞 */
export const DECISION_LABELS: Record<SeamDecision, string> = {
  unreviewed: '待核对',
  same: '确认是一处',
  split: '分成两处',
  'half-missing': '标成缺半',
};

export function findGroup(state: AppState, groupId: string): SeamGroup | undefined {
  return state.seamGroups.find((g) => g.id === groupId);
}

/** 记录人工结论与依据，打上时间戳 */
export function recordDecision(
  state: AppState,
  groupId: string,
  decision: SeamDecision,
  manualNote: string,
  hits?: CellHit[],
): void {
  const group = findGroup(state, groupId);
  if (!group) throw new Error(`未知分组 ${groupId}`);
  group.decision = decision;
  group.manualNote = manualNote.trim();
  group.evidence = buildEvidence(state, group, manualNote, hits);
  group.reviewedAt = new Date().toISOString();
}

function markerById(state: AppState, id: string): Marker | undefined {
  return state.markers.find((m) => m.id === id);
}

/**
 * 为一次判定生成系统侧依据：组内每条标记的代码、载体、墨色、
 * 各片段的源格坐标与完整度，以及人工确认时的点击来源（如有）。
 * 依据只引用不可变的源格坐标，不引用任何屏幕坐标。
 */
export function buildEvidence(
  state: AppState,
  group: SeamGroup,
  manualNote: string,
  hits?: CellHit[],
): string {
  const lines: string[] = [];
  lines.push(`分组 ${group.id}，候选标记 ${group.markerIds.length} 枚：`);
  for (const markerId of group.markerIds) {
    const m = markerById(state, markerId);
    if (!m) continue;
    const frags = m.fragments
      .map((f) => `图${f.tileId} 源格(col=${f.col},row=${f.row}) 覆盖${f.coverage}`)
      .join('；');
    lines.push(
      `- ${m.id} 代码「${m.code}」 载体=${m.surface === 'paper' ? '纸上印刷' : '地面读取'} 墨色=${m.ink} 片段: ${frags}`,
    );
  }
  if (hits && hits.length > 0) {
    lines.push(
      '确认时点击来源: ' +
        hits
          .map((h) => `图${h.tileId}(${h.cellCode})@(${h.col},${h.row}) 旋转${h.transformSnapshot.rotation}°翻面${h.transformSnapshot.flip ? '是' : '否'}`)
          .join(' | '),
    );
  }
  if (manualNote.trim()) lines.push(`人工依据: ${manualNote.trim()}`);
  return lines.join('\n');
}

/** 完整核对报告，供下载存档；所有坐标均为源格坐标 */
export function buildReport(state: AppState): string {
  const report = {
    generatedAt: new Date().toISOString(),
    tiles: state.tiles.map((t) => ({
      id: t.id,
      label: t.label,
      grid: { cols: t.cols, rows: t.rows },
      zOrder: t.zOrder,
      pickLocked: t.pickLocked,
      finalTransform: {
        position: t.transform.position,
        rotation: t.transform.rotation,
        flip: t.transform.flip,
        cellSize: t.transform.cellSize,
      },
    })),
    markers: state.markers.map((m) => ({
      id: m.id,
      code: m.code,
      surface: m.surface,
      displayStyle: m.style,
      ink: m.ink,
      sources: m.fragments,
      note: m.note ?? null,
    })),
    seamReview: state.seamGroups.map((g) => ({
      id: g.id,
      markerIds: g.markerIds,
      decision: g.decision,
      decisionLabel: DECISION_LABELS[g.decision],
      manualNote: g.manualNote,
      evidence: g.evidence,
      reviewedAt: g.reviewedAt ?? null,
    })),
  };
  return JSON.stringify(report, null, 2);
}
