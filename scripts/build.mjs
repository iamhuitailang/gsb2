import { build } from 'esbuild';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';

await rm('dist', { recursive: true, force: true });
await mkdir('dist', { recursive: true });
const result = await build({
  entryPoints: { app: 'src/main.js' },
  outdir: 'dist/assets',
  entryNames: '[name]-[hash]',
  chunkNames: '[name]-[hash]',
  bundle: true,
  splitting: true,
  format: 'esm',
  minify: true,
  metafile: true,
  target: 'chrome120',
  logLevel: 'warning',
});
const entry = Object.entries(result.metafile.outputs)
  .find(([, info]) => info.entryPoint === 'src/main.js');
const template = await readFile('src/page.html', 'utf8');
await writeFile('dist/index.html', template.replace('__APP_ENTRY__', '/' + entry[0].slice(5)));
try { await cp('public', 'dist', { recursive: true }); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
// 专用配色样式只保留明细数据实际引用的颜色，避免把整份设计调色板发给浏览器。
const registry = JSON.parse(await readFile('src/registry.json', 'utf8'));
const usedColors = new Set(Object.values(registry).map(item => item.color));
const palette = await readFile('public/entry-guide.css', 'utf8');
const trimmed = palette.split('\n').filter(line => {
  const match = line.match(/data-color="(p\d+)"/);
  return !match || usedColors.has(match[1]);
}).join('\n');
await writeFile('dist/entry-guide.css', trimmed);
await writeFile('dist/build-metadata.json', JSON.stringify(result.metafile, null, 2));
