import { build } from 'esbuild';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';

// Overview JavaScript budget: every statically loaded JS chunk together must
// stay under 18 KiB gzipped. Lazily imported chunks (calibration) are excluded.
const BUDGET = 18 * 1024;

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
await writeFile('dist/build-metadata.json', JSON.stringify(result.metafile, null, 2));

// Dynamic imports are not part of the overview transfer. Walk the static
// import graph from the entry chunk to collect exactly what the overview loads.
const outputs = result.metafile.outputs;
const staticChunks = new Set();
const queue = [entry[0]];
while (queue.length) {
  const file = queue.shift();
  if (staticChunks.has(file)) continue;
  staticChunks.add(file);
  const info = outputs[file];
  for (const imported of info?.imports ?? []) {
    if (imported.external) continue;
    // A dynamically imported chunk is fetched only on demand, not at startup.
    if (imported.kind === 'dynamic-import') continue;
    if (outputs[imported.path]) queue.push(imported.path);
  }
}

const sizes = [];
for (const [file, info] of Object.entries(outputs)) {
  if (!file.endsWith('.js')) continue;
  const body = await readFile(file);
  sizes.push({ file, raw: body.length, gzip: gzipSync(body).length, overview: staticChunks.has(file) });
}
const overview = sizes.filter(item => item.overview);
const overviewGzip = overview.reduce((sum, item) => sum + item.gzip, 0);

for (const item of sizes) {
  const tag = item.overview ? 'overview' : 'lazy';
  console.log(`${tag} ${item.file}: ${item.raw} bytes raw / ${item.gzip} gzip`);
}
console.log(`overview JavaScript: ${overviewGzip} bytes gzip (budget ${BUDGET})`);
if (overviewGzip > BUDGET) {
  console.error(`overview JavaScript exceeds the ${BUDGET}-byte budget`);
  process.exitCode = 1;
}
