/**
 * 导出：把原谱与移调谱导出为 JSON（结构化备份）与
 * 纯文本排练稿（简谱记号 + 实际音名 + 换调标记 + 延音/出界提示）。
 */

import { formatJianpu, midiToPitchName, prefersFlat } from './theory';
import { midiAt, scoreLength, zoneAt, type Score } from './model';
import type { RangeViolation, TieChange } from './engine';

export interface ExportBundle {
  exportedAt: string;
  original: Score;
  transposed: Score | null;
  violations: RangeViolation[];
  tieChanges: TieChange[];
}

export function exportJson(bundle: ExportBundle): string {
  return JSON.stringify(bundle, null, 2);
}

/** 触发浏览器下载（本地生成，不经过任何网络）。 */
export function downloadText(filename: string, text: string, mime = 'application/json'): void {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** 纯文本排练稿。 */
export function renderScoreText(score: Score): string {
  const lines: string[] = [];
  const length = scoreLength(score);
  lines.push(`《${score.title}》`);
  lines.push(score.description);
  lines.push('');

  for (const zone of score.zones) {
    lines.push(
      `[区] 位置 ${zone.start + 1}-${zone.end}｜1=${zone.key}` +
        (zone.marker ? `｜换调标记：${zone.marker}` : '（起始调）'),
    );
  }
  lines.push('');

  for (const voice of score.voices) {
    const rangeText =
      `${voice.range.min !== null ? midiToPitchName(voice.range.min) : '不限'}` +
      ` ~ ${voice.range.max !== null ? midiToPitchName(voice.range.max) : '不限'}`;
    lines.push(`声部：${voice.name}（可唱音域 ${rangeText}）`);

    const jianpu: string[] = [];
    const pitches: string[] = [];
    for (let p = 0; p < length; p++) {
      const note = score.notes[voice.id][p];
      const key = zoneAt(score, p).key;
      const midi = midiAt(score, voice.id, p);
      const glyph = formatJianpu(note.degree, note.octave, note.accidental);
      jianpu.push(`${p + 1}:${glyph}${note.tieToNext ? '⌒' : ''}`);
      pitches.push(`${p + 1}:${midiToPitchName(midi, prefersFlat(key))}`);
    }
    lines.push(`  简谱  ${jianpu.join('  ')}`);
    lines.push(`  实音  ${pitches.join('  ')}`);
    lines.push('');
  }

  return lines.join('\n');
}

export function renderBundleText(bundle: ExportBundle): string {
  const parts: string[] = [];
  parts.push('===== 原谱 =====');
  parts.push(renderScoreText(bundle.original));
  if (bundle.transposed) {
    parts.push('===== 移调谱 =====');
    parts.push(renderScoreText(bundle.transposed));
  }
  if (bundle.tieChanges.length) {
    parts.push('延音处理：');
    for (const t of bundle.tieChanges) parts.push(`- ${t.detail}`);
    parts.push('');
  }
  if (bundle.violations.length) {
    parts.push('出界音：');
    for (const v of bundle.violations) {
      parts.push(
        `- ${v.voiceName} 位置${v.position + 1} ${v.pitchName} ` +
          `${v.bound === 'max' ? '高于' : '低于'}${v.bound === 'max' ? '上限' : '下限'} ` +
          `${v.limitName}，相差 ${v.semitonesOver} 个半音`,
      );
    }
  }
  return parts.join('\n');
}
