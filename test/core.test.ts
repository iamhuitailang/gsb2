import { describe, expect, it } from 'vitest';
import {
  formatJianpu,
  keyRootOffset,
  midiToPitchName,
  noteToMidi,
  spellMidi,
} from '../src/lib/theory';
import { BUILTIN_SCORES, SCORE_A, SCORE_B } from '../src/lib/scores';
import { boundaryTies, collectTies, midiAt } from '../src/lib/model';
import {
  checkRanges,
  keyShiftSemitones,
  shiftOctave,
  slideBoundary,
  transposeZone,
} from '../src/lib/engine';

describe('乐理换算', () => {
  it('大调主音与音级偏移', () => {
    expect(keyRootOffset('C')).toBe(0);
    expect(keyRootOffset('G')).toBe(7);
    expect(keyRootOffset('Bb')).toBe(10);
    expect(noteToMidi('C', 1, 0, 0)).toBe(60);
    expect(noteToMidi('C', 7, 0, 0)).toBe(71);
    expect(noteToMidi('G', 7, -1, 0)).toBe(66); // G 调低音 7 = F#4
    expect(midiToPitchName(66)).toBe('F#4');
    expect(midiToPitchName(66, true)).toBe('Gb4');
  });

  it('反拼在 12 个调上对全部自然音往返一致', () => {
    for (const key of ['C', 'G', 'D', 'A', 'E', 'B', 'F#', 'F', 'Bb', 'Eb', 'Ab', 'Db']) {
      for (let degree = 1; degree <= 7; degree++) {
        for (const octave of [-1, 0, 1]) {
          const midi = noteToMidi(key, degree, octave, 0);
          const spelled = spellMidi(key, midi);
          expect(noteToMidi(key, spelled.degree, spelled.octave, spelled.accidental)).toBe(midi);
          expect(spelled.accidental).toBe(0);
          expect(spelled.degree).toBe(degree);
          expect(spelled.octave).toBe(octave);
        }
      }
    }
  });

  it('含临时升降的音也能往返', () => {
    const midi = noteToMidi('C', 5, 0, 1); // G#4
    expect(midiToPitchName(midi)).toBe('G#4');
    const spelled = spellMidi('F', midi); // 在 F 调里重拼
    expect(noteToMidi('F', spelled.degree, spelled.octave, spelled.accidental)).toBe(midi);
  });
  it('简谱字形', () => {
    expect(formatJianpu(5, 1, 0)).toBe('5˙');
    expect(formatJianpu(3, -1, -1)).toBe('♭3̣');
    expect(formatJianpu(1, 0, 1)).toBe('♯1');
  });
});

describe('内置谱面的同名异音与跨界延音', () => {
  it('谱一：同一个简谱音级（同字形）在两个调里发不同的音', () => {
    // 位置 2 与位置 7（下标 1 与 6）都是不带点的 7
    const sevenInC = midiAt(SCORE_A, 'lead', 1);
    const sevenInG = midiAt(SCORE_A, 'lead', 6);
    expect(sevenInC).toBe(71); // B4
    expect(sevenInG).toBe(78); // F#5
    expect(sevenInC).not.toBe(sevenInG);

    // 位置 3 与位置 8（下标 2 与 7）都是不带点的 3
    const threeInC = midiAt(SCORE_A, 'lead', 2);
    const threeInG = midiAt(SCORE_A, 'lead', 7);
    expect(threeInC).toBe(64); // E4
    expect(threeInG).toBe(71); // B4
    expect(threeInC).not.toBe(threeInG);
  });

  it('谱一：位置 4→5 是跨界延音且原谱两端同音', () => {
    const ties = boundaryTies(SCORE_A);
    expect(ties.some((t) => t.from === 3 && t.to === 4 && t.samePitch)).toBe(true);
    expect(midiAt(SCORE_A, 'lead', 3)).toBe(midiAt(SCORE_A, 'lead', 4));
  });

  it('谱二：两条跨界延音，伴唱有出界音', () => {
    expect(boundaryTies(SCORE_B).length).toBeGreaterThanOrEqual(2);
    const v = checkRanges(SCORE_B);
    const echoOver = v.find((x) => x.voiceId === 'echo' && x.position === 6);
    expect(echoOver).toBeDefined();
    // F4=65，上限 D4=62，差 3 个半音
    expect(echoOver!.semitonesOver).toBe(3);
    expect(echoOver!.bound).toBe('max');
  });
});

describe('移调：保留音高 vs 音级随调走', () => {
  it('keep-pitch：实际音高不变、拼写按新调重写', () => {
    const r = transposeZone(SCORE_A, 1, 'C', 'keep-pitch', 'break');
    for (const voice of SCORE_A.voices) {
      for (let p = 4; p < 8; p++) {
        expect(midiAt(r.score, voice.id, p)).toBe(midiAt(SCORE_A, voice.id, p));
      }
      // 未选区音高与记号纹丝不动（延音断开只影响 tieToNext，单独断言）
      for (let p = 0; p < 4; p++) {
        const a = r.score.notes[voice.id][p];
        const b = SCORE_A.notes[voice.id][p];
        expect([a.degree, a.octave, a.accidental]).toEqual([b.degree, b.octave, b.accidental]);
        expect(midiAt(r.score, voice.id, p)).toBe(midiAt(SCORE_A, voice.id, p));
      }
    }
    // G 区低音 7=F#4(66)，在 C 调里应重拼为 ♯4
    const changed = r.changes.find((c) => c.voiceId === 'lead' && c.position === 6);
    expect(changed!.after.midi).toBe(changed!.before.midi);
    expect(changed!.after.accidental).toBe(1);
    expect(changed!.after.degree).toBe(4);
  });

  it('keep-degree：记号不动，整体平移两个调的半音差', () => {
    const shift = keyShiftSemitones('G', 'A'); // +2
    expect(shift).toBe(2);
    const r = transposeZone(SCORE_A, 1, 'A', 'keep-degree', 'break');
    for (const voice of SCORE_A.voices) {
      for (let p = 4; p < 8; p++) {
        expect(midiAt(r.score, voice.id, p)).toBe(midiAt(SCORE_A, voice.id, p) + 2);
        expect(r.score.notes[voice.id][p].degree).toBe(SCORE_A.notes[voice.id][p].degree);
      }
    }
  });

  it('未选中的区在两种模式下都保持原状', () => {
    for (const mode of ['keep-pitch', 'keep-degree'] as const) {
      const r = transposeZone(SCORE_A, 0, 'F', mode, 'break');
      for (const voice of SCORE_A.voices) {
        for (let p = 4; p < 8; p++) {
          expect(midiAt(r.score, voice.id, p)).toBe(midiAt(SCORE_A, voice.id, p));
        }
      }
    }
  });
});

describe('跨界延音策略', () => {
  it('break：断开连接但音高不变', () => {
    const r = transposeZone(SCORE_A, 1, 'A', 'keep-degree', 'break');
    const tie = r.tieChanges.find((t) => t.from === 3 && t.to === 4)!;
    expect(tie.action).toBe('broken');
    expect(r.score.notes.lead[3].tieToNext).toBe(false);
  });

  it('connect：区内一侧对齐到区外音，延音保持连贯', () => {
    // keep-degree 会把 G 区整体抬 2 个半音，延音两端因此错开；
    // connect 应把位置 4 拉回位置 3 的音高
    const r = transposeZone(SCORE_A, 1, 'A', 'keep-degree', 'connect');
    expect(midiAt(r.score, 'lead', 3)).toBe(midiAt(r.score, 'lead', 4));
    const tie = r.tieChanges.find((t) => t.from === 3 && t.to === 4)!;
    expect(tie.action).toBe('realigned');
    expect(r.score.notes.lead[3].tieToNext).toBe(true);
  });

  it('connect 且两端本来同音时标记 kept', () => {
    const r = transposeZone(SCORE_A, 1, 'C', 'keep-pitch', 'connect');
    const tie = r.tieChanges.find((t) => t.from === 3 && t.to === 4)!;
    expect(tie.action).toBe('kept');
    expect(midiAt(r.score, 'lead', 3)).toBe(midiAt(r.score, 'lead', 4));
  });
});

describe('八度移动与边界滑动', () => {
  it('shiftOctave 只动选中位置，相邻连接状态被重算', () => {
    const r = shiftOctave(SCORE_A, 'lead', [2], 1);
    expect(midiAt(r.score, 'lead', 2)).toBe(midiAt(SCORE_A, 'lead', 2) + 12);
    expect(midiAt(r.score, 'lead', 3)).toBe(midiAt(SCORE_A, 'lead', 3));
    // 位置 2 不在任何延音上，故无受影响连接
    expect(r.affectedTies.length).toBe(0);

    const r2 = shiftOctave(SCORE_A, 'lead', [3], 1);
    expect(r2.affectedTies.some((t) => t.from === 3 && t.to === 4)).toBe(true);
  });

  it('slideBoundary 只改变被划走位置的调中心解释，并报告受影响连接', () => {
    // 把 G 区边界从位置 4 挪到位置 3：位置 3 改由 G 调解释
    const r = slideBoundary(SCORE_A, 1, 3);
    expect(r.score.zones[0].end).toBe(3);
    expect(r.score.zones[1].start).toBe(3);
    const moved = r.repitched.find((x) => x.position === 3 && x.voiceId === 'lead')!;
    expect(moved.before.midi).not.toBe(moved.after.midi);
    // 记号没动
    expect(r.score.notes.lead[3].degree).toBe(SCORE_A.notes.lead[3].degree);
    // 原跨界延音 (3,4) 现在整个落在 G 区内，不再跨界
    const stillCross = collectTies(r.score).filter((t) => t.crossesBoundary);
    expect(stillCross.some((t) => t.from === 3)).toBe(false);
    expect(r.affectedTies.some((t) => t.from === 3 && t.to === 4)).toBe(true);
  });
});

describe('内置数据完整性', () => {
  it('两段谱都可通过全部结构检查', () => {
    for (const score of BUILTIN_SCORES) {
      const len = score.notes[score.voices[0].id].length;
      for (const v of score.voices) {
        expect(score.notes[v.id].length).toBe(len);
      }
      // 区连续覆盖 0..len
      let cursor = 0;
      for (const z of score.zones) {
        expect(z.start).toBe(cursor);
        cursor = z.end;
      }
      expect(cursor).toBe(len);
    }
  });
});
