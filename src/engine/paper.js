/**
 * paper.js — 纸张尺寸（mm）与页边距预设。
 * 屏幕渲染时按 CSS 96dpi 换算：1mm = 96/25.4 px。
 */

export const MM_TO_PX = 96 / 25.4;

export const PAPER_SIZES = {
  A4: { label: 'A4 (210 × 297 mm)', widthMm: 210, heightMm: 297 },
  A5: { label: 'A5 (148 × 210 mm)', widthMm: 148, heightMm: 210 },
  B5: { label: 'B5 (176 × 250 mm)', widthMm: 176, heightMm: 250 },
  Letter: { label: 'Letter (216 × 279 mm)', widthMm: 215.9, heightMm: 279.4 },
  Legal: { label: 'Legal (216 × 356 mm)', widthMm: 215.9, heightMm: 355.6 },
};

export const MARGIN_PRESETS = {
  narrow: { label: '窄边距 (10mm)', top: 10, bottom: 10, left: 10, right: 10 },
  normal: { label: '常规 (20mm)', top: 20, bottom: 20, left: 20, right: 20 },
  wide: { label: '宽边距 (30mm)', top: 30, bottom: 30, left: 30, right: 30 },
  binding: { label: '装订线 (上20 下20 左35 右15)', top: 20, bottom: 20, left: 35, right: 15 },
};

export function resolveGeometry(paperKey, orientation, margins) {
  const paper = PAPER_SIZES[paperKey];
  const portraitW = paper.widthMm;
  const portraitH = paper.heightMm;
  const pageWidthMm = orientation === 'portrait' ? portraitW : portraitH;
  const pageHeightMm = orientation === 'portrait' ? portraitH : portraitW;

  const pageWidthPx = pageWidthMm * MM_TO_PX;
  const pageHeightPx = pageHeightMm * MM_TO_PX;
  const marginPx = {
    top: margins.top * MM_TO_PX,
    bottom: margins.bottom * MM_TO_PX,
    left: margins.left * MM_TO_PX,
    right: margins.right * MM_TO_PX,
  };
  return {
    paperKey,
    orientation,
    pageWidthMm,
    pageHeightMm,
    pageWidthPx,
    pageHeightPx,
    contentWidthPx: pageWidthPx - marginPx.left - marginPx.right,
    contentHeightPx: pageHeightPx - marginPx.top - marginPx.bottom,
    marginPx,
    marginMm: { ...margins },
  };
}
