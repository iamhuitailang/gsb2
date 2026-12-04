import type { Cue, Speaker, SubtitleVersion, Word } from './types';
import { uid } from './time';

/**
 按等长词快速构造带词级时间戳的字幕（虚构小样，毫秒为单位）。
 保留 source* 字段：任何编辑都不许回写。
 */
function makeCue(
  speaker: Speaker,
  start: number,
  end: number,
  words: string[],
  opts: Partial<Pick<Cue, 'minVisibleMs' | 'laneOverride'>> = {},
): Cue {
  const span = end - start;
  const step = span / words.length;
  const wordObjs: Word[] = words.map((text, i) => ({
    id: uid('w'),
    text,
    start: start + step * i,
    end: start + step * (i + 1),
  }));
  return {
    id: uid('cue'),
    speaker,
    sourceStart: start,
    sourceEnd: end,
    start,
    end,
    words: wordObjs,
    laneOverride: opts.laneOverride ?? null,
    minVisibleMs: opts.minVisibleMs ?? 500,
    lock: { position: false, content: false },
  };
}

function buildVersionA(): Cue[] {
  return [
    // ① 接半句：B 在 A 收尾时接话，结尾同刻（8000 / 8000）
    makeCue('A', 0, 4200, ['我', '先', '说', '一下', '这个', '项目', '的', '背景'], {
      minVisibleMs: 800,
    }),
    makeCue('B', 3500, 8000, ['对', '然后', '我', '这边', '补充', '两句', '细节'], {
      minVisibleMs: 700,
    }),
    // ② 两人一起说：完全重叠 800ms
    makeCue('A', 8000, 11500, ['那', '我们', '直接', '开始', '测试', '吧']),
    makeCue('B', 8000, 10700, ['好', '我', '这边', '也', '准备好了']),
    // ⑤ 抢话：A 还没说完，B 抢先开口（重叠 700ms）
    makeCue('A', 11500, 15200, ['我', '觉得', '这个', '方案', '还得', '再', '想想']),
    makeCue('B', 14500, 18500, ['要不', '先', '看看', '数据', '再', '决定']),
    // ④ 旧句结束、新句开头同刻（18500 / 18500），半开区间内不占行
    makeCue('A', 18500, 22800, ['行', '那就', '按', '这个', '思路', '往下走']),
    // ③ 三句入屏、最多两行：26500~27000 三句同时在场
    makeCue('B', 22800, 27000, ['我', '明天', '之前', '把', '文档', '整理', '出来']),
    makeCue('A', 25000, 29500, ['我', '负责', '把', '测试', '用例', '补齐'], {
      minVisibleMs: 1000,
    }),
    makeCue('B', 26500, 31000, ['另外', '评审会', '约在', '周四', '下午']),
  ];
}

/** 版本 B：在 A 基础上做过手工调整，用于对比漏字与遮挡 */
function buildVersionB(base: Cue[]): Cue[] {
  const cues = base.map((c) => ({
    ...c,
    id: c.id,
    words: c.words.map((w) => ({ ...w })),
    lock: { ...c.lock },
  }));

  // 1) 把 c8（B 的"文档"句）切掉头两个词 -> 对比时版本 B 漏字
  const c8 = cues[7];
  const keepFrom = c8.words[2].start;
  c8.words = c8.words.slice(2).map((w) => ({ ...w }));
  c8.start = keepFrom;
  c8.sourceStart = c8.sourceStart; // 源稿时间保持不动

  // 2) 剪开 c6（A 的"方案"句），在"想想"前断成两句
  const c6 = cues[5];
  const cutWord = c6.words[5]; // "再"
  const splitPoint = cutWord.start;
  const second: Cue = {
    ...c6,
    id: uid('cue'),
    words: c6.words.slice(5).map((w) => ({ ...w })),
    start: splitPoint,
    end: c6.end,
    laneOverride: null,
    lock: { position: false, content: false },
  };
  c6.words = c6.words.slice(0, 5);
  c6.end = splitPoint;
  cues.splice(6, 0, second);

  // 3) 末句 c10 手工固定到第 1 行：26500 时第 1 行被 c9 占着，制造一次抢行冲突
  const c10 = cues[cues.length - 1];
  c10.laneOverride = 0;
  return cues;
}

export const VERSION_A: SubtitleVersion = (() => {
  const cues = buildVersionA();
  return { id: 'A', label: '版本 A · 源稿小样', cues, duration: 32000 };
})();

export const VERSION_B: SubtitleVersion = (() => {
  const cues = buildVersionB(VERSION_A.cues);
  return { id: 'B', label: '版本 B · 手工调整稿', cues, duration: 32000 };
})();

export interface Bookmark {
  label: string;
  at: number;
  hint: string;
}

/** 复核样例：覆盖题目要求的全部同刻情形 */
export const BOOKMARKS: Bookmark[] = [
  { label: '接半句', at: 3500, hint: 'B 在 A 收尾时接话，8.000s 两句同刻收束' },
  { label: '一起说', at: 8000, hint: '两人同刻开口，宽屏各占一行' },
  { label: '抢话', at: 14500, hint: 'A 未说完 B 抢先，重叠 700ms' },
  { label: '旧收新开同刻', at: 18500, hint: 'B 句结束与 A 句开始落在同一毫秒' },
  { label: '三句挤两行', at: 26500, hint: '三句同时在场，看谁被推迟及下一处补显时刻' },
];
