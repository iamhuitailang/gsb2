/**
 * 谱面数据模型。
 *
 * 谱子由若干「区」组成，每个区有自己的调中心（1=X）；
 * 区边界上的换调标记就是简谱里常见的“过门后转 1=G”。
 * 一个区可含多个声部（voiceId），各声部独立限制可唱音域。
 */

import { noteToMidi, rootMidi } from './theory';

export interface Note {
  /** 简谱音级 1..7 */
  degree: number;
  /** 八度偏移：0 为调中心主音所在八度，+1 高八度，-1 低八度 */
  octave: number;
  /** 临时升降半音数：+1 升、-1 降、0 无记号 */
  accidental: number;
  /** 时长（拍）；延音通过 duration 体现，并可用 tieToNext 跨过区边界 */
  duration: number;
  /** 与下一个位置同音高相连（跨区延音时为 true） */
  tieToNext?: boolean;
}

export interface VoiceRange {
  /** 可唱最低 / 最高 MIDI 音高；null 表示该方向不限制 */
  min: number | null;
  max: number | null;
}

export interface Voice {
  id: string;
  name: string;
  range: VoiceRange;
}

export interface Zone {
  /** 该区包含的位置索引（从 0 开始、连续不重叠） */
  start: number;
  /** 该区结束位置（不含） */
  end: number;
  /** 调中心音名，例如 "C"、"G"、"Bb" */
  key: string;
  /** 换调标记文案，null 表示首区（不显示“转”字） */
  marker: string | null;
}

export interface Score {
  title: string;
  description: string;
  voices: Voice[];
  zones: Zone[];
  /** notes[voiceId][position]，每个位置一个音 */
  notes: Record<string, Note[]>;
}

/** 位置总数（所有声部等长）。 */
export function scoreLength(score: Score): number {
  const first = score.voices[0];
  return score.notes[first.id].length;
}

/** 找到覆盖某位置的区。 */
export function zoneAt(score: Score, position: number): Zone {
  const zone = score.zones.find((z) => position >= z.start && position < z.end);
  if (!zone) throw new Error(`位置 ${position} 不在任何区内`);
  return zone;
}

/** 某位置某声部的实际 MIDI 音高。 */
export function midiAt(score: Score, voiceId: string, position: number): number {
  const note = score.notes[voiceId][position];
  return noteToMidi(zoneAt(score, position).key, note.degree, note.octave, note.accidental);
}

export interface TieLink {
  voiceId: string;
  /** 延音起点位置 */
  from: number;
  /** 延音终点位置（from 的下一个位置） */
  to: number;
  /** 是否跨越区/调中心边界 */
  crossesBoundary: boolean;
  /** 两端实际 MIDI 是否一致（保持连贯时应为 true） */
  samePitch: boolean;
}

/** 扫描全谱，列出所有延音连接，并标注是否跨界、两端是否同音高。 */
export function collectTies(score: Score): TieLink[] {
  const links: TieLink[] = [];
  const length = scoreLength(score);
  for (const voice of score.voices) {
    const line = score.notes[voice.id];
    for (let p = 0; p < length - 1; p++) {
      if (!line[p].tieToNext) continue;
      const leftZone = zoneAt(score, p);
      const rightZone = zoneAt(score, p + 1);
      const crosses = leftZone !== rightZone;
      links.push({
        voiceId: voice.id,
        from: p,
        to: p + 1,
        crossesBoundary: crosses,
        samePitch: midiAt(score, voice.id, p) === midiAt(score, voice.id, p + 1),
      });
    }
  }
  return links;
}

/** 跨界延音（本工具要重点处理的那一类）。 */
export function boundaryTies(score: Score): TieLink[] {
  return collectTies(score).filter((t) => t.crossesBoundary);
}

/** 深拷贝谱面，所有移调操作都在拷贝上进行。 */
export function cloneScore(score: Score): Score {
  return structuredClone(score);
}

/** 调中心主音的参考 MIDI（用于界面显示“1 实际唱什么”）。 */
export function keyRootPitch(key: string): number {
  return rootMidi(key);
}
