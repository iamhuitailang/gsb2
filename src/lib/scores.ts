/**
 * 两段内置小谱。
 *
 * 谱一《过门换调》：C 大调四句后过门转到 G 大调，刻意安排两处“看起来同一个
 * 简谱音级、实际音高不同”的对照，并在换调处放一条跨界延音。
 *
 * 谱二《近关系滑动》：C -> F -> C 的两次换调，含两条跨界延音，
 * 以及一个超出伴唱音域的高音，用于演示出界提示与半音差。
 *
 * 八度约定：简谱 1（无八度点）锚定在中央 C 所在八度带，
 * 即 C 调 1=C4(MIDI 60)、G 调 1=G4(67)、F 调 1=F4(65)。
 * 所有实际音高都可由 theory.noteToMidi 推出，界面与导出里会直接标出。
 */

import type { Score } from './model';

/** 便捷构造：一个音，省略字段取默认值。 */
function n(
  degree: number,
  octave = 0,
  accidental = 0,
  duration = 1,
  tieToNext = false,
) {
  return { degree, octave, accidental, duration, tieToNext };
}

export const SCORE_A: Score = {
  title: '谱一 · 过门换调（1=C → 1=G）',
  description:
    '前 4 拍在 C 大调，过门后转 G 大调。同名异音对照：位置 1 与位置 5 都是不带点的简谱 1' +
    '（C4 对 G4），位置 2 与位置 7 都是不带点的简谱 7（B4 对 F#5）；' +
    '此外位置 3 与位置 8 的简谱 3 也分别唱 E4 与 B4。' +
    '位置 4→5 是跨换调边界的延音，两端同为 G4 但拼写由 5 变成 1。',
  voices: [
    { id: 'lead', name: '主旋律', range: { min: 48, max: 79 } },
    { id: 'echo', name: '伴唱', range: { min: 48, max: 72 } },
  ],
  zones: [
    { start: 0, end: 4, key: 'C', marker: null },
    { start: 4, end: 8, key: 'G', marker: '过门后 1=G' },
  ],
  notes: {
    // C 区实音：C4 B4 E4 G4(延) ｜ G 区实音：G4 A4 F#4 B3
    lead: [
      n(1),                 // 1  C4(60)
      n(7),                 // 2  对照点甲：C 调的 7 = B4(71)
      n(3),                 // 3  对照点乙：C 调的 3 = E4(64)
      n(5, 0, 0, 2, true),  // 4  G4(67)，跨界延音
      n(1),                 // 5  G 调 1 = G4(67)，同音不同拼写
      n(2),                 // 6  A4(69)
      n(7),                 // 7  对照点甲：G 调的 7 = F#4(66)，与位置 2 字形相同
      n(3),                 // 8  对照点乙：G 调的 3 = B3(59)，与位置 3 字形相同
    ],
    // 伴唱：低声部跟唱；位置 4→5 同为 E3，在 G 调里要写成低音两点的 6
    echo: [
      n(6, -1),                  // A3(57)
      n(5, -1),                  // G3(55)
      n(1, -1),                  // C3(48)
      n(3, -1, 0, 2, true),      // E3(52)，跨界延音
      n(6, -2),                  // G 调低音两点 6 = E3(52)，同音不同拼写
      n(5, -1),                  // D4(62)
      n(1, -1),                  // G3(55)
      n(6),                      // E4(64)
    ],
  },
};

export const SCORE_B: Score = {
  title: '谱二 · 近关系滑动（1=C → 1=F → 1=C）',
  description:
    '三个区两次换调。主旋律位置 4→5、伴唱位置 7→8 各有一条同音高跨界延音' +
    '（拼写随调改变）；伴唱位置 7 的 F4 超出其音域上界 D4 共 3 个半音。',
  voices: [
    { id: 'lead', name: '主旋律', range: { min: 53, max: 81 } },
    { id: 'echo', name: '伴唱', range: { min: 48, max: 62 } },
  ],
  zones: [
    { start: 0, end: 3, key: 'C', marker: null },
    { start: 3, end: 7, key: 'F', marker: '1=F' },
    { start: 7, end: 10, key: 'C', marker: '回到 1=C' },
  ],
  notes: {
    // 实音：C4 D4 E4 | F4(延) G4 A4 C4(延) | C4 A4 G4
    lead: [
      n(1),                       // 1  C4(60)
      n(2),                       // 2  D4(62)
      n(3),                       // 3  E4(64)
      n(4, 0, 0, 2, true),        // 4  C 调 4 = F4(65)，延进 F 区
      n(1),                       // 5  F 调 1 = F4(65)，同音不同拼写
      n(2),                       // 6  G4(67)
      n(5, -1, 0, 2, true),       // 7  F 调低音 5 = C4(60)，延回 C 区
      n(1),                       // 8  C 调 1 = C4(60)
      n(6),                       // 9  A4(69)
      n(5),                       // 10 G4(67)
    ],
    echo: [
      n(5, -1),                   // 0 C 区 G3(55)
      n(6, -1),                   // 1 C 区 A3(57)
      n(7, -1),                   // 2 C 区 B3(59)
      n(1, -1),                   // 3 F 区 C3(48)
      n(5, -2),                   // 4 F 区低音两点 5 = C3(48)
      n(6, -2),                   // 5 F 区低音两点 6 = D3(50)
      n(1, 0, 0, 2, true),        // 6 F 区末音 F4(65)，跨界延音，且高出上界 D4(62) 3 个半音
      n(4, 0),                    // 7 C 区 4 = F4(65)，同音不同拼写
      n(1, -1),                   // 8 C 区 C3(48)
      n(6, -1),                   // 9 C 区 A3(57)
    ],
  },
};

export const BUILTIN_SCORES: Score[] = [SCORE_A, SCORE_B];
