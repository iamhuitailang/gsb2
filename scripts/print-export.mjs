/**
 * 手工核对导出文本：把原谱 + 一次移调谱打印到控制台。
 * 运行：npx vite-node scripts/print-export.mjs（vite 6 自带 vite-node）
 */
import { SCORE_A } from '../src/lib/scores.ts';
import { transposeZone } from '../src/lib/engine.ts';
import { renderBundleText } from '../src/lib/export.ts';

const result = transposeZone(SCORE_A, 1, 'A', 'keep-degree', 'connect');
const bundle = {
  exportedAt: new Date().toISOString(),
  original: SCORE_A,
  transposed: result.score,
  violations: result.violations,
  tieChanges: result.tieChanges,
};
console.log(renderBundleText(bundle));
