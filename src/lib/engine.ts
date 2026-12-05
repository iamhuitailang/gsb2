/**
 * 移调引擎。全部为纯函数：输入原谱，返回新谱与逐项变化记录，
 * 未选中的区在结构上不会被改动。
 */

import {
  formatJianpu,
  keyRootOffset,
  midiToPitchName,
  noteToMidi,
  prefersFlat,
  spellMidi,
} from './theory';
import {
  boundaryTies,
  cloneScore,
  collectTies,
  midiAt,
  scoreLength,
  zoneAt,
  type Note,
  type Score,
  type TieLink,
  type Voice,
} from './model';

/** keep-pitch：保留听到的实际音高，音级随新调重拼；keep-degree：音级记号不动，音高随调走。 */
export type TransposeMode = 'keep-pitch' | 'keep-degree';
/** 跨界延音策略：break 断开；connect 保持听感连贯（必要时调整区内一侧的拼写）。 */
export type TiePolicy = 'break' | 'connect';

export interface NoteSnapshot {
  degree: number;
  octave: number;
  accidental: number;
  midi: number;
  pitchName: string;
}

export interface NoteChange {
  voiceId: string;
  position: number;
  reason: 'transpose' | 'tie-align';
  before: NoteSnapshot;
  after: NoteSnapshot;
}

export interface TieChange {
  voiceId: string;
  from: number;
  to: number;
  action: 'broken' | 'kept' | 'realigned';
  detail: string;
}

export interface RangeViolation {
  voiceId: string;
  voiceName: string;
  position: number;
  midi: number;
  pitchName: string;
  bound: 'min' | 'max';
  limitMidi: number;
  limitName: string;
  /** 超出上限或低于下限的半音数（恒为正） */
  semitonesOver: number;
}

export interface TransposeResult {
  score: Score;
  changes: NoteChange[];
  tieChanges: TieChange[];
  violations: RangeViolation[];
}

function snapshot(score: Score, voiceId: string, position: number): NoteSnapshot {
  const note = score.notes[voiceId][position];
  const midi = midiAt(score, voiceId, position);
  return {
    degree: note.degree,
    octave: note.octave,
    accidental: note.accidental,
    midi,
    pitchName: midiToPitchName(midi, prefersFlat(zoneAt(score, position).key)),
  };
}

function noteSnapshot(note: Note, key: string): NoteSnapshot {
  const midi = noteToMidi(key, note.degree, note.octave, note.accidental);
  return {
    degree: note.degree,
    octave: note.octave,
    accidental: note.accidental,
    midi,
    pitchName: midiToPitchName(midi, prefersFlat(key)),
  };
}

/**
 * 移调单个区。
 * @param zoneIndex 要移调的区下标
 * @param targetKey 新区的调中心
 */
export function transposeZone(
  source: Score,
  zoneIndex: number,
  targetKey: string,
  mode: TransposeMode,
  tiePolicy: TiePolicy,
): TransposeResult {
  const before = cloneScore(source);
  const after = cloneScore(source);
  const zone = after.zones[zoneIndex];
  if (!zone) throw new Error(`区下标越界：${zoneIndex}`);
  const oldKey = zone.key;
  if (oldKey === targetKey) {
    return { score: after, changes: [], tieChanges: [], violations: checkRanges(after) };
  }

  const changes: NoteChange[] = [];
  const tieChanges: TieChange[] = [];

  // 1) 区内各音按模式处理
  for (const voice of after.voices) {
    for (let p = zone.start; p < zone.end; p++) {
      const oldSnap = snapshot(before, voice.id, p);
      const note = after.notes[voice.id][p];

      if (mode === 'keep-pitch') {
        // 实际音高不动，按新调重拼写
        const spelled = spellMidi(targetKey, oldSnap.midi);
        note.degree = spelled.degree;
        note.octave = spelled.octave;
        note.accidental = spelled.accidental;
      }
      // keep-degree：记号原样保留，音高随调中心自然平移，无需改 note

      const newSnap = noteSnapshot(note, targetKey);
      changes.push({
        voiceId: voice.id,
        position: p,
        reason: 'transpose',
        before: oldSnap,
        after: newSnap,
      });
    }
  }

  // 2) 换调标记
  zone.key = targetKey;
  if (zoneIndex > 0) zone.marker = `1=${targetKey}`;

  // 3) 处理与该区相接的跨界延音
  const edgeTies = boundaryTies(before).filter(
    (t) =>
      (t.from >= zone.start && t.from < zone.end) !==
      (t.to >= zone.start && t.to < zone.end),
  );

  for (const tie of edgeTies) {
    const insidePos = tie.from >= zone.start && tie.from < zone.end ? tie.from : tie.to;
    const outsidePos = insidePos === tie.from ? tie.to : tie.from;
    const leftNote = after.notes[tie.voiceId][tie.from];

    if (tiePolicy === 'break') {
      leftNote.tieToNext = false;
      tieChanges.push({
        voiceId: tie.voiceId,
        from: tie.from,
        to: tie.to,
        action: 'broken',
        detail: `位置 ${tie.from + 1}→${tie.to + 1} 的跨界延音已断开，两端各自独立`,
      });
      continue;
    }

    // connect：未选区不能动，所以一律把区内一侧对齐到区外一侧的实际音高
    const targetMidi = midiAt(after, tie.voiceId, outsidePos);
    const insideNote = after.notes[tie.voiceId][insidePos];
    const preAlign = noteSnapshot(insideNote, targetKey);
    const spelled = spellMidi(targetKey, targetMidi);
    insideNote.degree = spelled.degree;
    insideNote.octave = spelled.octave;
    insideNote.accidental = spelled.accidental;
    const postAlign = noteSnapshot(insideNote, targetKey);

    if (preAlign.midi === targetMidi) {
      tieChanges.push({
        voiceId: tie.voiceId,
        from: tie.from,
        to: tie.to,
        action: 'kept',
        detail: `位置 ${tie.from + 1}→${tie.to + 1} 两端本来就是 ${postAlign.pitchName}，延音自然连贯`,
      });
    } else {
      tieChanges.push({
        voiceId: tie.voiceId,
        from: tie.from,
        to: tie.to,
        action: 'realigned',
        detail:
          `位置 ${insidePos + 1} 为保持延音连贯，从 ${preAlign.pitchName} ` +
          `对齐到区外音 ${postAlign.pitchName}（简谱改写为 ${formatJianpu(postAlign.degree, postAlign.octave, postAlign.accidental)}）`,
      });
      changes.push({
        voiceId: tie.voiceId,
        position: insidePos,
        reason: 'tie-align',
        before: preAlign,
        after: postAlign,
      });
    }
  }

  return { score: after, changes, tieChanges, violations: checkRanges(after) };
}

/** 全声部音域检查，返回每个出界音及超出的半音数。 */
export function checkRanges(score: Score): RangeViolation[] {
  const out: RangeViolation[] = [];
  const length = scoreLength(score);
  for (const voice of score.voices) {
    for (let p = 0; p < length; p++) {
      const midi = midiAt(score, voice.id, p);
      const { min, max } = voice.range;
      if (min !== null && midi < min) {
        out.push(violation(voice, p, midi, 'min', min));
      } else if (max !== null && midi > max) {
        out.push(violation(voice, p, midi, 'max', max));
      }
    }
  }
  return out;
}

function violation(
  voice: Voice,
  position: number,
  midi: number,
  bound: 'min' | 'max',
  limit: number,
): RangeViolation {
  return {
    voiceId: voice.id,
    voiceName: voice.name,
    position,
    midi,
    pitchName: midiToPitchName(midi),
    bound,
    limitMidi: limit,
    limitName: midiToPitchName(limit),
    semitonesOver: bound === 'max' ? midi - limit : limit - midi,
  };
}

export interface OctaveShiftResult {
  score: Score;
  shifted: { voiceId: string; position: number; before: NoteSnapshot; after: NoteSnapshot }[];
  /** 八度移动后同音高关系被改变的延音连接 */
  affectedTies: TieLink[];
}

/**
 * 单独移动若干音的八度。只改写命中的位置，随后只重算与这些位置
 * 相邻的延音连接状态（结构上其它音保持不动）。
 */
export function shiftOctave(
  source: Score,
  voiceId: string,
  positions: number[],
  direction: 1 | -1,
): OctaveShiftResult {
  const before = cloneScore(source);
  const after = cloneScore(source);
  const shifted: OctaveShiftResult['shifted'] = [];
  const hit = new Set(positions);

  for (const p of positions) {
    const note = after.notes[voiceId][p];
    const beforeSnap = snapshot(before, voiceId, p);
    note.octave += direction;
    shifted.push({
      voiceId,
      position: p,
      before: beforeSnap,
      after: snapshot(after, voiceId, p),
    });
  }

  // 只重算端点命中的连接
  const affectedTies = collectTies(after).filter(
    (t) => t.voiceId === voiceId && (hit.has(t.from) || hit.has(t.to)),
  );

  return { score: after, shifted, affectedTies };
}

export interface BoundarySlideResult {
  score: Score;
  /** 受影响的连接（含滑动后的最新同音高状态） */
  affectedTies: TieLink[];
  /** 因换区而实际音高发生变化的位置 */
  repitched: { voiceId: string; position: number; before: NoteSnapshot; after: NoteSnapshot }[];
}

/**
 * 滑动某区的起始边界（即把 zoneIndex 与上一个区之间的分界挪到 newStart）。
 * 音符记号一律不动，变化的只是“由哪个调中心解释这些记号”。
 */
export function slideBoundary(
  source: Score,
  zoneIndex: number,
  newStart: number,
): BoundarySlideResult {
  if (zoneIndex < 1 || zoneIndex >= source.zones.length) {
    throw new Error('只能滑动非首区的起始边界');
  }
  const before = cloneScore(source);
  const after = cloneScore(source);
  const prev = after.zones[zoneIndex - 1];
  const zone = after.zones[zoneIndex];
  if (newStart <= prev.start || newStart >= zone.end) {
    throw new Error('新边界超出相邻区范围');
  }

  const oldStart = zone.start;
  prev.end = newStart;
  zone.start = newStart;

  const lo = Math.min(oldStart, newStart);
  const hi = Math.max(oldStart, newStart);
  const repitched: BoundarySlideResult['repitched'] = [];
  for (const voice of after.voices) {
    for (let p = lo; p < hi; p++) {
      repitched.push({
        voiceId: voice.id,
        position: p,
        before: snapshot(before, voice.id, p),
        after: snapshot(after, voice.id, p),
      });
    }
  }

  // 受影响连接：端点落在变动区间内，或本身就是跨界延音
  const affectedTies = collectTies(after).filter(
    (t) =>
      (t.from >= lo - 1 && t.to <= hi) ||
      (t.crossesBoundary && t.to >= lo && t.from <= hi),
  );

  return { score: after, affectedTies, repitched };
}

/** 两个调中心相差的半音数（用于界面提示整体平移量）。 */
export function keyShiftSemitones(fromKey: string, toKey: string): number {
  return keyRootOffset(toKey) - keyRootOffset(fromKey);
}
