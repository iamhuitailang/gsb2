import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  buildSampleDeck,
  exportDemoPackage,
  findBranchLeaks,
  findShortestDivergentRoutes,
  validateDeck,
} from '../core/index.js';

/**
 * 生成内置样例演示包（需求 5）：
 * 输出 samples/triangle-merge.demo.json，内含讲义数据、全部路径、
 * 前置图层、画面签名与校验和，重开可复现。
 */
function main(): void {
  const deck = buildSampleDeck();
  const index = validateDeck(deck);

  const leaks = findBranchLeaks(index, 'p1-main');
  if (leaks.length) {
    throw new Error(`样例存在分支图层残留: ${JSON.stringify(leaks)}`);
  }

  const divergence = findShortestDivergentRoutes(index, 'p1-main', 's4-merge');
  if (!divergence) throw new Error('样例缺少预期的三角会合分歧');

  const pkg = exportDemoPackage(deck, index);
  const outPath = resolve(process.cwd(), 'samples/triangle-merge.demo.json');
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');

  console.log('已生成演示包:', outPath);
  console.log('校验和:', pkg.checksum);
  console.log('录制冷路径数:', pkg.replays.reduce((n, r) => n + r.paths.length, 0));
  console.log('会合分歧差异项:', divergence.differingItemIds.join(', '));
  console.log('  路线A:', divergence.routeA.operationLabels.join(' → '));
  console.log('  路线B:', divergence.routeB.operationLabels.join(' → '));
}

main();
