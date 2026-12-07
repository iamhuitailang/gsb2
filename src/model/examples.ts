/** 内置示例数据。 */
import { Pt, Seg, pt } from '../geometry/primitives';
import { PaperDocument, TextSegment } from './types';

const basePaper = { width: 460, height: 320, cellSize: 26 };

/**
 * 示例一：一个 Y 形交点把纸分成三片。
 * 两条裁线在纸内部同点汇合（非交叉），平面细分恰好得到 3 个内部面。
 */
export function exampleYJunction(): PaperDocument {
  const segments: TextSegment[] = [
    {
      id: 'S1',
      text: '春眠不觉晓处处闻啼鸟',
      origin: pt(40, 60),
      cellSize: 26,
      readingEnd: 'start',
    },
    {
      id: 'S2',
      text: '夜来风雨声花落知多少',
      origin: pt(40, 200),
      cellSize: 26,
      readingEnd: 'end',
    },
  ];

  // 交点贴近第一行文字：两条臂都穿过 S1，使 S1 散在全部三片上，便于核对编号。
  const junction: Pt = pt(200, 80);
  const cuts: Seg[] = [
    { a: pt(0, 30), b: junction },
    { a: junction, b: pt(460, 30) },
    { a: junction, b: pt(150, 320) },
  ];

  return {
    paper: { ...basePaper },
    segments,
    cutGroups: [
      {
        id: 'G1',
        label: 'Y 形交点（分三片）',
        segments: cuts,
      },
    ],
    fragments: [],
    sequence: [],
  };
}

/**
 * 示例二：裁线刚好过段首线（第一格的左边沿）。
 * 段首格子与裁线相碰，应标存疑；折线两端都落在纸边上，把纸切成两半，
 * 裁开后首字归属仍可核对。
 */
export function exampleHeadLine(): PaperDocument {
  const segments: TextSegment[] = [
    {
      id: 'H1',
      text: '关关雎鸠在河之洲',
      origin: pt(120, 130),
      cellSize: 26,
      readingEnd: 'start',
    },
  ];

  // 段首格左上角 (120,130)、左下角 (120,156)；折线拐点取在左边沿中点 (120,143)。
  // 两段分别延伸到纸边，形成贯穿裁切，拐点处只是端点相接（合法）。
  const kink: Pt = pt(120, 143);
  const cuts: Seg[] = [
    { a: pt(0, 30), b: kink },
    { a: kink, b: pt(460, 260) },
  ];

  return {
    paper: { ...basePaper },
    segments,
    cutGroups: [
      {
        id: 'G1',
        label: '裁线过段首线（存疑格）',
        segments: cuts,
      },
    ],
    fragments: [],
    sequence: [],
  };
}
