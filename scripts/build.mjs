import { build } from 'esbuild';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';

await rm('dist', { recursive: true, force: true });
await mkdir('dist', { recursive: true });
const result = await build({
  entryPoints: ['src/main.js', 'src/stats.worker.js'],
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
const outputs = Object.entries(result.metafile.outputs);
const entry = outputs.find(([, info]) => info.entryPoint === 'src/main.js');
const workerEntry = outputs.find(([, info]) => info.entryPoint === 'src/stats.worker.js');
// metafile 的键形如 "dist/assets/stats.worker-XXXX.js"
const workerName = workerEntry[0].split('/').pop();
const appFile = entry[0];
// esbuild 0.25 不会重写 new Worker(new URL(...))，这里把字面量替换为带 hash 的实际产物。
await writeFile(appFile, (await readFile(appFile, 'utf8')).replace(
  'new URL("./stats.worker.js",import.meta.url)',
  `new URL("./${workerName}",import.meta.url)`,
));
const template = await readFile('src/page.html', 'utf8');
await writeFile('dist/index.html', template.replace('__APP_ENTRY__', '/' + entry[0].slice('dist/'.length)));
try { await cp('public', 'dist', { recursive: true }); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
await writeFile('dist/build-metadata.json', JSON.stringify(result.metafile, null, 2));
