/**
 * 调色板（经 dataviz 校验脚本通过）：
 * 分类色固定顺序 蓝→青→橙→紫→红；状态色独立保留，绝不与系列色混用。
 * 颜色来自 :root / [data-theme] 上的 CSS 自定义属性，深浅色模式自动切换。
 */
function cssVar(name: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

export const PALETTE = {
  get series1() {
    return cssVar('--series-1', '#2a78d6');
  },
  get series2() {
    return cssVar('--series-2', '#1baf7a');
  },
  get series3() {
    return cssVar('--series-3', '#eb6834');
  },
  get series4() {
    return cssVar('--series-4', '#6250d6');
  },
  get series5() {
    return cssVar('--series-5', '#e34948');
  },
  get statusGood() {
    return cssVar('--status-good', '#0ca30c');
  },
  get statusWarning() {
    return cssVar('--status-warning', '#fab219');
  },
  get statusCritical() {
    return cssVar('--status-critical', '#d03b3b');
  },
  get waveform() {
    return cssVar('--waveform', '#5598e7');
  },
  get grid() {
    return cssVar('--gridline', '#e1e0d9');
  },
  get inkPrimary() {
    return cssVar('--ink-primary', '#0b0b0b');
  },
  get inkSecondary() {
    return cssVar('--ink-secondary', '#52514e');
  },
  get inkMuted() {
    return cssVar('--ink-muted', '#898781');
  },
  get surface() {
    return cssVar('--surface-1', '#fcfcfb');
  },
  get gapFill() {
    return cssVar('--gap-fill', 'rgba(42,120,214,0.1)');
  },
  get regionFill() {
    return cssVar('--region-fill', 'rgba(98,80,214,0.12)');
  },
  get sourceFill() {
    return cssVar('--source-fill', 'rgba(235,104,52,0.16)');
  },
};

export type SegmentColorRole = 'copied' | 'blend';
