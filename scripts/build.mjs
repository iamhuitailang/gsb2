import { build } from 'esbuild';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { splitLookup } from './split-lookup.mjs';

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
await splitLookup();
