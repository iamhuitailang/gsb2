import type { Conflict, Cue, SubtitleVersion } from './types';
import { formatSrtTime } from './time';
import { cueText } from './edit';

/** 导出 SRT 预览；末尾附上尚未解决的冲突清单（题目要求随导出携带） */
export function exportSrt(version: SubtitleVersion, conflicts: Conflict[], cues: Cue[]): string {
  const lines: string[] = [];
  const cueMap = new Map(cues.map((c) => [c.id, c]));

  version.cues.forEach((cue, i) => {
    lines.push(String(i + 1));
    lines.push(`${formatSrtTime(cue.start)} --> ${formatSrtTime(cue.end)}`);
    lines.push(`${cue.speaker}: ${cueText(cue)}`);
    if (cue.lock.position || cue.lock.content) {
      const flags = [
        cue.lock.position ? '位置锁' : null,
        cue.lock.content ? '内容锁' : null,
      ].filter(Boolean);
      lines.push(`[已锁定: ${flags.join('、')}]`);
    }
    lines.push('');
  });

  if (conflicts.length > 0) {
    lines.push('');
    lines.push('==== 未解决冲突（导出时仍存在） ====');
    conflicts.forEach((conflict, i) => {
      const cue = cueMap.get(conflict.cueId);
      const tag =
        conflict.type === 'deferred'
          ? '推迟'
          : conflict.type === 'dropped'
            ? '挤掉'
            : conflict.type === 'collision'
              ? '抢行'
              : '最短时长';
      lines.push(
        `${i + 1}. [${tag}] ${formatSrtTime(conflict.at)} 字幕 ${conflict.cueId}（${cue?.speaker ?? '?'}）: ${conflict.message}`,
      );
    });
  }

  return lines.join('\n');
}

export function downloadText(filename: string, text: string): void {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
