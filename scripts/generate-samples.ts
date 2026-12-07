/**
 * 生成实测用素材(要求 5):
 * 两份只在角落相差一格的固定图样(4×4),各导出
 *  - 纯小格图 SVG
 *  - 附横向(0°)示例方向的 SVG
 *  - 附纵向(90°)示例方向的 SVG
 * 输出到 public/samples/(已在 .gitignore,可用本脚本随时恢复)。
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { straightPath } from '../src/geometry/collision.ts';
import { builtinSymbols } from '../src/symbols.ts';
import { symbolToSVG } from '../src/ui/export-svg.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'public', 'samples');
await mkdir(outDir, { recursive: true });

const ids = ['builtin-corner-full', 'builtin-corner-missing'];
const dirs = [
  // 0° 法线朝下(-y),负偏移落到第 0 行;90° 法线朝左(-x),正偏移落到第 0 列
  { deg: 0, tag: 'dir0-horizontal', offset: -16 },
  { deg: 90, tag: 'dir90-vertical', offset: 16 },
];

for (const id of ids) {
  const sym = builtinSymbols().find((s) => s.id === id)!;
  const slug = id.replace('builtin-', '');

  await writeFile(join(outDir, `${slug}.svg`), symbolToSVG(sym), 'utf8');

  for (const d of dirs) {
    const svg = symbolToSVG(sym, { withDirs: [straightPath(sym.size, d.deg, d.offset)] });
    await writeFile(join(outDir, `${slug}-${d.tag}.svg`), svg, 'utf8');
  }
  console.log(`已生成 ${slug} 的 3 份 SVG(纯图 + 两个示例方向)`);
}
console.log(`输出目录: ${outDir}`);
