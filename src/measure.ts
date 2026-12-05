import type { Block, PageSetup, Units } from './model.js';

export const MM_PER_PT = 0.3528;

/** 栏内文字行宽（毫米） */
export function columnWidthMm(setup: PageSetup): number {
  const usable =
    setup.paperWidthMm - setup.marginMm * 2 - (setup.columns - 1) * setup.columnGapMm;
  return usable / setup.columns;
}

/** 每行可容纳的汉字数（按 1 字 ≈ 1em 估算） */
export function charsPerLine(setup: PageSetup): number {
  const charMm = setup.fontSizePt * MM_PER_PT;
  return Math.max(4, Math.floor(columnWidthMm(setup) / charMm));
}

/** 行高（格）：1.5 倍字距 */
export function lineHeightUnits(setup: PageSetup): Units {
  const mm = setup.fontSizePt * MM_PER_PT * 1.5;
  return mm / setup.mmPerUnit;
}

/** 一段文字折成几行 */
export function textLines(text: string, cpl: number): number {
  return text
    .split('\n')
    .reduce((n, seg) => n + Math.max(1, Math.ceil(seg.length / cpl)), 0);
}

const r1 = (x: number): number => Math.round(x * 10) / 10;

/**
 * 测量块高（格）。
 * 文字类块由字级与行宽推出；图与已知块高直接给定；留白按理想高度参与初始估算。
 */
export function measureBlock(b: Block, cpl: number, lh: Units): Units {
  switch (b.kind) {
    case 'para':
      return r1(textLines(b.text, cpl) * lh + 1.2);
    case 'hint':
      return r1(textLines(b.text, cpl) * lh + 2.4);
    case 'legend':
      return r1((b.items.length + 1) * lh + 1.6);
    case 'caption':
      return r1(textLines(b.text, cpl) * lh + 0.6);
    case 'figure':
    case 'solid':
      return b.heightUnits;
    case 'space':
      return b.ideal;
  }
}
