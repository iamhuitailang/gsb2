/**
 * 乐理基础：调中心、音级（简谱 1..7）、临时升降号与 MIDI 音高之间的换算。
 *
 * 约定：
 * - MIDI 音高 60 = 中央 C（C4），每 +1 为一个半音。
 * - 简谱音级 degree 取 1..7；octave 为相对调中心主音所在八度的八度偏移。
 * - accidental 为临时升降，单位是半音：+1 升、-1 降、0 还原/无记号。
 */

/** 大调自然音级相对主音的半音数（1=0，2=2，3=4，4=5，5=7，6=9，7=11）。 */
export const MAJOR_SCALE_OFFSETS = [0, 2, 4, 5, 7, 9, 11] as const;

/** 升号体系音名（按半音顺序）。 */
const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;
/** 降号体系音名（按半音顺序）。 */
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'] as const;

/** 全部 12 个大调调中心（1=X），同时给出简谱里习惯的升降写法。 */
export const KEY_CENTERS = [
  'C', 'G', 'D', 'A', 'E', 'B', 'F#',
  'F', 'Bb', 'Eb', 'Ab', 'Db',
] as const;

export type KeyCenter = (typeof KEY_CENTERS)[number];

/** 含降号的调优先用降号体系记音名。 */
export function prefersFlat(key: string): boolean {
  return key.includes('b');
}

/** 调中心主音相对 C 的半音数，例如 G -> 7、Bb -> 10。 */
export function keyRootOffset(key: string): number {
  const names: readonly string[] = prefersFlat(key) ? FLAT_NAMES : SHARP_NAMES;
  const idx = names.indexOf(key);
  if (idx < 0) throw new Error(`未知调中心：${key}`);
  return idx;
}

/**
 * 把任意调中心的主音（简谱 1，无八度点）锚定到中央 C 所在八度带，
 * 返回其 MIDI 音高（60..71）。例如 C 调 1=C4(60)、G 调 1=G4(67)、F 调 1=F4(65)。
 */
export function rootMidi(key: string): number {
  return 60 + keyRootOffset(key);
}

/** 把 MIDI 音高转成音名 + 八度，例如 60 -> "C4"。 */
export function midiToPitchName(midi: number, useFlat = false): string {
  const names = useFlat ? FLAT_NAMES : SHARP_NAMES;
  const name = names[((midi % 12) + 12) % 12];
  const octave = Math.floor(midi / 12) - 1;
  return `${name}${octave}`;
}

/** 音级 1..7 的自然音半音偏移，非法音级直接报错。 */
export function degreeOffset(degree: number): number {
  if (!Number.isInteger(degree) || degree < 1 || degree > 7) {
    throw new Error(`音级必须是 1..7 的整数，收到：${degree}`);
  }
  return MAJOR_SCALE_OFFSETS[degree - 1];
}

/** 简谱记号 -> 实际 MIDI 音高。 */
export function noteToMidi(
  key: string,
  degree: number,
  octave: number,
  accidental: number,
): number {
  return rootMidi(key) + degreeOffset(degree) + octave * 12 + accidental;
}

export interface NoteSpelling {
  degree: number;
  octave: number;
  accidental: number;
}

/**
 * 把实际 MIDI 音高反拼成某调下的简谱记号。
 *
 * 选择顺序（与读谱直觉一致）：
 * 1. 优先取临时升降绝对值最小的自然音（多数近关系转调都能落在自然音上）；
 * 2. 并列时选八度偏移更接近 0 的；
 * 3. 再并列取音级更小的，保证结果确定。
 */
export function spellMidi(key: string, midi: number): NoteSpelling {
  const root = rootMidi(key);
  let best: NoteSpelling | null = null;
  let bestScore: number | null = null;

  for (let octave = -2; octave <= 2; octave++) {
    for (let degree = 1; degree <= 7; degree++) {
      const natural = root + degreeOffset(degree) + octave * 12;
      const accidental = midi - natural;
      // 简谱临时记号只接受重降以内的常见范围
      if (Math.abs(accidental) > 2) continue;
      const score = Math.abs(accidental) * 100 + Math.abs(octave) * 10 + degree;
      if (bestScore === null || score < bestScore) {
        bestScore = score;
        best = { degree, octave, accidental };
      }
    }
  }
  if (!best) throw new Error(`无法把 MIDI ${midi} 反拼到调 ${key}`);
  return best;
}

/** 两 MIDI 音高之间相差的半音数（目标 - 原始）。 */
export function semitoneDiff(fromMidi: number, toMidi: number): number {
  return toMidi - fromMidi;
}

// ---- 简谱显示用的小工具 ----

const DEGREE_GLYPHS = ['1', '2', '3', '4', '5', '6', '7'] as const;
/** 高八度点（U+02D9 点在上方），低八度点（U+0323 点在下方），可叠加。 */
const HIGH_DOT = '˙';
const LOW_DOT = '̣';

/** 临时升降记号；0 返回空串。 */
export function accidentalGlyph(accidental: number): string {
  if (accidental > 0) return '♯'.repeat(accidental);
  if (accidental < 0) return '♭'.repeat(-accidental);
  return '';
}

/** 把音级/八度/临时升降渲染成简谱字符串，例如 (5,1,0) -> "5˙"、(3,-1,-1) -> "♭3̣"。 */
export function formatJianpu(degree: number, octave: number, accidental: number): string {
  const core = DEGREE_GLYPHS[degree - 1];
  const prefix = accidentalGlyph(accidental);
  const suffix =
    octave > 0 ? HIGH_DOT.repeat(octave) : octave < 0 ? LOW_DOT.repeat(-octave) : '';
  return `${prefix}${core}${suffix}`;
}
