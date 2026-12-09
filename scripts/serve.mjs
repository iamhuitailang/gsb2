import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import { config } from '../src/config.js';

const root = resolve('dist');
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.png': 'image/png', '.css': 'text/css',
};
const wait = ms => new Promise(done => setTimeout(done, ms));
const send = (res, content, status = 200, type = 'application/json; charset=utf-8') => {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(type.startsWith('application/json') ? JSON.stringify(content) : content);
};
async function feed(req, res, url) {
  const key = url.searchParams.get('key') ?? 'A';
  const round = Number(url.searchParams.get('round') ?? 1);
  const after = Number(url.searchParams.get('after') ?? 0);
  let sequence = Array.from({ length: 560 }, (_, i) => i + 1);
  if (config.mode === 0) sequence.splice(400, 0, 2, 11, 29);
  if (config.mode === 1 && !after) sequence = sequence.slice(0, 280);
  if (config.mode === 2) sequence.splice(3, 0, 238, 177);
  if (config.mode === 3) sequence.splice(559, 0, 97);
  if (config.mode === 4) sequence.push(500, 501, 502);
  res.writeHead(200, {
    'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  });
  for (let i = 0; i < sequence.length; i += 28) {
    if (res.destroyed) return;
    const chunk = sequence.slice(i, i + 28).filter(n => n > after).map(n => JSON.stringify({
      key, round, serial: n, channel: n % 36, value: (n * 31) % 245,
      withdrawn: config.mode === 3 && n > 539 && n % 36 === 25,
    })).join('\n');
    if (chunk) res.write(chunk + '\n');
    await wait(round === 1 ? 14 : 5);
  }
  res.end();
}

async function route(req, res, url) {
  if (url.pathname === '/api/feed') return feed(req, res, url);
  let pathname = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
  const file = resolve(root, '.' + pathname);
  if (!file.startsWith(root + sep)) return send(res, 'Not found', 404, 'text/plain');
  let info;
  try { info = await stat(file); }
  catch { return send(res, 'Not found', 404, 'text/plain'); }
  if (!info.isFile()) return send(res, 'Not found', 404, 'text/plain');
  const type = types[extname(file)] ?? 'application/octet-stream';
  if (/^(text\/|application\/javascript)/.test(type) && /gzip/.test(req.headers['accept-encoding'] ?? '')) {
    const chunks = [];
    for await (const chunk of createReadStream(file)) chunks.push(chunk);
    const body = gzipSync(Buffer.concat(chunks));
    res.writeHead(200, { 'Content-Type': type, 'Content-Encoding': 'gzip', 'Content-Length': body.length,
      'Cache-Control': 'no-cache', 'Vary': 'Accept-Encoding' });
    return res.end(body);
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': info.size, 'Cache-Control': 'no-cache' });
  createReadStream(file).pipe(res);
}

createServer(async (req, res) => {
  try { await route(req, res, new URL(req.url, 'http://localhost')); }
  catch {
    if (!res.headersSent) send(res, 'Unable to serve request', 500, 'text/plain');
    else res.end();
  }
}).listen(Number(process.env.PORT ?? 4173), '127.0.0.1', function () {
  console.log('http://127.0.0.1:' + this.address().port);
});
