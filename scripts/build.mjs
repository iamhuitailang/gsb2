import { build } from 'esbuild';
import { mkdir, readFile, rm, writeFile, cp, copyFile } from 'node:fs/promises';
import { config } from '../src/config.js';

await rm('dist', { recursive: true, force: true });
await mkdir('dist/assets', { recursive: true });
const result = await build({ entryPoints: { main: 'src/main.js' }, outdir: 'dist/assets',
  entryNames: '[name]-[hash]', chunkNames: '[name]-[hash]', bundle: true, splitting: true,
  format: 'esm', minify: true, target: 'chrome120', metafile: true, external: ['/reference/*'] });
const entry = Object.entries(result.metafile.outputs).find(([, info]) => info.entryPoint === 'src/main.js')[0];
const html = (await readFile('src/page.html', 'utf8')).replaceAll('__TITLE__', config.title).replace('__ENTRY__', '/' + entry.slice(5));
await writeFile('dist/index.html', html);
await writeFile('dist/build-meta.json', JSON.stringify(result.metafile, null, 2));
try { await cp('public', 'dist', { recursive: true }); }
catch (error) { if (error.code !== 'ENOENT') throw error; }

if (config.family === 'assets') {
  const folder = 'dist/reference';
  await mkdir(folder, { recursive: true });
  function noise(seed, size) {
    let word = seed;
    const bytes = Buffer.alloc(size);
    for (let index = 0; index < size; index++) {
      word ^= word << 13; word ^= word >>> 17; word ^= word << 5;
      bytes[index] = word & 255;
    }
    return bytes;
  }
  function wav(frequency) {
    const rate = 22050;
    const length = rate * 2;
    const bytes = Buffer.alloc(44 + length * 2);
    bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4);
    bytes.write('WAVEfmt ', 8); bytes.writeUInt32LE(16, 16);
    bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
    bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * 2, 28);
    bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
    bytes.write('data', 36); bytes.writeUInt32LE(length * 2, 40);
    for (let i = 0; i < length; i++) bytes.writeInt16LE(Math.round(8000 * Math.sin(2 * Math.PI * i * frequency / rate)), 44 + 2 * i);
    return bytes;
  }
  if (config.index === 0) {
    for (const [variant, rev] of [['A', 1], ['B', 2]]) {
      const labels = Array.from({length: 700}, (_, i) => ({ code: `${variant}-${i + 1}`, stamp: noise((rev * 3000 + i) * 191, 32).toString('base64') }));
      await writeFile(`${folder}/ticket-${variant}.mjs`, `export const samples=${JSON.stringify(labels)};export const text=${JSON.stringify(`${variant}版 · 修订${rev}`)};`);
    }
  } else if (config.index === 1) {
    await writeFile(`${folder}/gauge.css`, '.short{color:rgb(45, 103, 92)}.long{color:rgb(137, 60, 69)}\n' + Array.from({length: 820}, (_, i) => `.ring-${i}{--tooth-sample:'${noise(3757 * (i + 1), 28).toString('base64')}';}`).join('\n'));
  } else if (config.index === 2) {
    for (const name of ['wide','narrow']) {
      const samples = Array.from({length: 1400}, (_, i) => `<rect x="${i%140}" y="${Math.floor(i/140)}" width="1" height="1" fill="#${noise((i+71)*(name==='wide'?1741:811),3).toString('hex')}"/>`).join('');
      await writeFile(`${folder}/${name}.svg`, `<svg xmlns="http://www.w3.org/2000/svg" width="560" height="180" viewBox="0 0 140 45"><title>${name}</title><g transform="scale(1 3)">${samples}</g><text x="5" y="41" font-size="8">${name}</text></svg>`);
    }
  } else if (config.index === 3) {
    await writeFile(`${folder}/low.wav`, wav(392));
    await writeFile(`${folder}/high.wav`, wav(523));
  } else {
    await copyFile('assets/review.woff2', `${folder}/review.woff2`);
  }
}

if (config.screening) {
  const folder = 'dist/reference';
  await mkdir(folder, { recursive: true });
  let seed = config.uid * 391353;
  function bytes(length) {
    const result = Buffer.alloc(length);
    for (let index = 0; index < length; index++) {
      seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
      result[index] = seed & 255;
    }
    return result.toString('base64');
  }
  const guides = Array.from({ length: 570 }, (_, i) => ({ label: '校准记录 ' + (i + 1), figure: bytes(112) }));
  // A/B 两个圆周方向从当前记录回查校准表时，各自固定对应表中的一条，
  // 打开校准表后可按 data-guide-no 核对自己的对应条目。
  const batchGuides = {
    A: config.uid % guides.length + 1,
    B: (config.uid * 7 + 13) % guides.length + 1,
  };
  await writeFile(`${folder}/inspection-notes.mjs`,
    `export const guides=${JSON.stringify(guides)};\nexport const batchGuides=${JSON.stringify(batchGuides)};`);
}
