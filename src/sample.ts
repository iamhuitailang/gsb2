import type { LessonDoc, PageSetup } from './model.js';

/** 两种纸宽，供打印前核对 */
export const PAPER_WIDTHS = [
  { name: '纸宽A · A4（210mm）', paperWidthMm: 210 },
  { name: '纸宽B · 16开（184mm）', paperWidthMm: 184 },
] as const;

export function defaultSetup(paperWidthMm: number): PageSetup {
  return {
    paperWidthMm,
    marginMm: 16,
    columns: 2,
    columnGapMm: 8,
    fontSizePt: 12,
    columnHeightUnits: 100,
    mmPerUnit: 3,
  };
}

/**
 * 内置小样：100 格可用高度 + 三个已知块高（30 / 45 / 15），
 * 两段同组留白（手工 4/10/16、自动 2/8/12）。
 * 手算：固定 90，可用 10，理想合计 18 → 共需省 8，
 * 同组同步等分 → 留白① 10→6（省4），留白② 8→4（省4），栏内正好排满。
 */
export const SAMPLE_DOC: LessonDoc = {
  title: '100格小样（核算用）',
  blocks: [
    { kind: 'solid', id: 'sA', label: '短文甲（已知高 30 格）', heightUnits: 30 },
    {
      kind: 'space',
      id: 'w1',
      label: '留白①',
      min: 4,
      ideal: 10,
      max: 16,
      group: '讲解',
      origin: 'manual',
      note: '口头说明留白',
    },
    { kind: 'solid', id: 'sB', label: '提示块（已知高 45 格）', heightUnits: 45 },
    {
      kind: 'space',
      id: 'w2',
      label: '留白②',
      min: 2,
      ideal: 8,
      max: 12,
      group: '讲解',
      origin: 'auto',
      note: '版式自动留',
    },
    { kind: 'solid', id: 'sC', label: '图例（已知高 15 格）', heightUnits: 15 },
  ],
};

/** 示范教案：虚构内容，覆盖短文 / 提示块 / 图例 / 图与题注 / 手工留白 / 锁定块 / 跨栏续接 */
export const DEMO_DOC: LessonDoc = {
  title: '《江河晨曲》排练教案（虚构示范）',
  blocks: [
    {
      kind: 'para',
      id: 'p1',
      label: '曲目说明',
      text: '《江河晨曲》为青少年乐团而作，全曲约六分钟。今日排练重点在第一主题的节奏对齐：弦乐先分声部过一遍，再与木管合排。指挥提醒各声部注意弱起小节的进入时机，宁可晚半拍，不可抢。',
    },
    {
      kind: 'hint',
      id: 'h1',
      label: '提示块·口头说明',
      text: '口头说明：此处停两分钟，示范弓法，不发谱；请首席看指挥手势。',
    },
    {
      kind: 'space',
      id: 'wa',
      label: '口头讲解留白',
      min: 3,
      ideal: 8,
      max: 14,
      group: '讲解',
      origin: 'manual',
      note: '老师口述要点，学生笔记',
    },
    {
      kind: 'legend',
      id: 'lg1',
      label: '图例',
      items: ['△ 分奏（div.）', '□ 齐奏（unis.）', '◇ 独奏（solo）', '⌒ 延音记号'],
    },
    {
      kind: 'para',
      id: 'p2',
      label: '指挥笔记·上',
      text: '第一主题从第五小节进入，弦乐组注意弓速均匀；铜管在第九小节的强奏要收住，不要盖住旋律。此处连续两段排练记录较长，会在换栏处断开，下栏接续阅读。',
    },
    {
      kind: 'figure',
      id: 'fig1',
      label: '弦乐座位示意图',
      heightUnits: 20,
    },
    {
      kind: 'caption',
      id: 'cap1',
      label: '题注·图1',
      text: '图1 弦乐座位示意图（彩排站位，正式演出再调）',
      figureId: 'fig1',
      maxDistance: 5,
    },
    {
      kind: 'para',
      id: 'p3',
      label: '指挥笔记·下',
      continuesFrom: 'p2',
      text: '（接上）第十二小节起转为弱奏，打击乐全体休止四小节；排练时先不合打击乐，待弦乐音准稳定后再加入。',
    },
    {
      kind: 'space',
      id: 'wb',
      label: '提问时间留白',
      min: 2,
      ideal: 6,
      max: 12,
      group: '讲解',
      origin: 'manual',
      note: '学生提问，口头解答',
    },
    {
      kind: 'hint',
      id: 'h2',
      label: '本周曲目',
      text: '本周曲目：《江河晨曲》第一、二主题；下周加第三主题。',
      locked: { column: 1, y: 4 },
    },
    {
      kind: 'para',
      id: 'p4',
      label: '结束语',
      text: '下课前请各声部长检查谱架与椅子归位，下节课带齐铅笔与弱音器。',
    },
  ],
};
