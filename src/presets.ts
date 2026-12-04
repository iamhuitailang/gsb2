import type { BeatDef, ScoreState } from './model.ts';
import { createState, makeBeat, TICKS_PER_BEAT } from './model.ts';

const b2 = (): BeatDef => makeBeat(2, 1);
const b3 = (): BeatDef => makeBeat(3, 1);
const b5 = (): BeatDef => makeBeat(5, 1);
/** 跨两拍的三等分：组首 + 续拍占位。 */
const span3 = (): [BeatDef, BeatDef] => [makeBeat(3, 2), makeBeat(3, 1)];

/**
 * 谱例 1「基础对齐」：4/4 两小节。
 * 三行分法不同但起点时刻重合；第 2 小节含五等分，相邻很近的事件能看出先后。
 */
function demoBasic(): ScoreState {
  const n = 8;
  const t = (beat: number, offset = 0): number => beat * TICKS_PER_BEAT + offset;
  const beats: BeatDef[][] = [
    [b2(), b2(), b2(), b2(), b3(), b3(), b5(), b5()],
    [b3(), b3(), b3(), b3(), b3(), b3(), b3(), b3()],
    [b2(), b5(), b2(), b5(), b2(), b2(), b2(), b2()],
  ];
  const marks: number[][] = [
    // A：每拍拍点 + 第 1 小节第三拍的后半拍
    [t(0), t(1), t(2), t(2, 15), t(3), t(4), t(5), t(6), t(7)],
    // B：三等分，拍点与 A 重合，格内事件错开
    [t(0), t(0, 10), t(0, 20), t(1), t(2), t(2, 10), t(3), t(4), t(5), t(6), t(7)],
    // C：五等分行，12 tick 与 B 的 10 tick 挨得很近但不同刻
    [t(0), t(0, 6), t(0, 12), t(1), t(2), t(3), t(4), t(5), t(6), t(7)],
  ];
  return createState(
    [{ numerator: 4 }, { numerator: 4 }],
    beats.map((r) => r.slice(0, n)),
    marks,
  );
}

/**
 * 谱例 2「跨拍三等分」：4/4 两小节。
 * A 行第 2-3 拍是跨两拍的三等分（每格 20 tick），C 行第 6 拍从单拍三等分
 * 改成普通二等分；第 1 小节尾（tick=120）三行都有记号，合拍只报一回。
 */
function demoCrossBeat(): ScoreState {
  const [s0, s1] = span3();
  const beats: BeatDef[][] = [
    [b2(), s0, s1, b2(), b2(), b2(), b2(), b2()],
    [b2(), b2(), b2(), b2(), b2(), b2(), b2(), b2()],
    [b3(), b3(), b3(), b3(), b3(), b3(), b2(), b2()],
  ];
  const t = (beat: number, offset = 0): number => beat * TICKS_PER_BEAT + offset;
  const marks: number[][] = [
    // 跨拍三等分：tick 30 / 50 / 70 / 90；小节线 tick 120 与其他人重合
    [t(0), t(1), t(1, 20), t(2, 10), t(3), t(4), t(5), t(6), t(7)],
    // 规整二分，每个拍点
    [t(0), t(0, 15), t(1), t(2), t(3), t(4), t(5), t(6), t(7)],
    // 前六拍三等分，后两拍二等分；tick 120 同样落在小节线上
    [t(0), t(1), t(2), t(3), t(4), t(5), t(6), t(6, 15), t(7)],
  ];
  return createState([{ numerator: 4 }, { numerator: 4 }], beats, marks);
}

/**
 * 谱例 3「五等分与重分格练习」：3/4 两小节。
 * 中间一拍（第 2 拍）三行分法各不相同，方便现场演示
 * "改分法 -> 保留原时刻 / 贴到新格 -> 退回堆叠" 的完整流程。
 */
function demoQuintuple(): ScoreState {
  const beats: BeatDef[][] = [
    [b2(), b3(), b2(), b2(), b5(), b2()],
    [b5(), b5(), b5(), b3(), b3(), b3()],
    [b2(), b2(), b2(), b2(), b2(), b2()],
  ];
  const t = (beat: number, offset = 0): number => beat * TICKS_PER_BEAT + offset;
  const marks: number[][] = [
    [t(0), t(1), t(1, 10), t(1, 20), t(2), t(3), t(4), t(4, 6), t(4, 12), t(5)],
    [t(0), t(0, 6), t(1), t(2), t(3), t(4), t(5)],
    [t(0), t(1), t(2), t(3), t(4), t(5)],
  ];
  return createState([{ numerator: 3 }, { numerator: 3 }], beats, marks);
}

export interface Preset {
  id: string;
  name: string;
  hint: string;
  build: () => ScoreState;
}

export const PRESETS: Preset[] = [
  {
    id: 'basic',
    name: '谱例 1 · 基础对齐',
    hint: '二/三/五等分混排，注意第 1 拍 B(10tick) 与 C(12tick) 很近却不同刻',
    build: demoBasic,
  },
  {
    id: 'cross',
    name: '谱例 2 · 跨拍三等分',
    hint: 'A 行第 2–3 拍跨两拍三等分；第 1 小节尾三行同刻，播放只响一声',
    build: demoCrossBeat,
  },
  {
    id: 'quintuple',
    name: '谱例 3 · 重分格练习',
    hint: '点第 2 拍的分法标签改分法，试试"贴到新格"后再把堆叠退回来',
    build: demoQuintuple,
  },
];
