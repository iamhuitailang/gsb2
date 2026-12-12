import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import { archive, describe, totalLength } from '../src/fixtures.mjs';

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
const packs = { R1: archive('R1'), R2: archive('R2') };
let published = 'R1';
let shortenNext = false;

async function servePack(req, res, requestedRevision) {
  const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '');
  const [start, requestedEnd] = range ? range.slice(1).map(Number) : [0, totalLength - 1];
  if (start > requestedEnd || start >= totalLength) {
    res.writeHead(416, { 'Content-Range': 'bytes */' + totalLength });
    return res.end();
  }
  const last = Math.min(requestedEnd, totalLength - 1);
  const partialFault = shortenNext;
  shortenNext = false;
  await wait(start < 16384 ? 460 : 90);
  const revision = requestedRevision ?? published;
  const end = partialFault ? start + Math.floor((last - start) / 3) : last;
  const content = packs[revision].subarray(start, end + 1);
  const headers = {
    'Content-Type': 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Content-Length': content.length,
    'X-Archive-Revision': revision,
    'ETag': '"' + revision + '"',
    'Cache-Control': 'no-store',
  };
  if (range || partialFault) headers['Content-Range'] = `bytes ${start}-${end}/${totalLength}`;
  res.writeHead(range || partialFault ? 206 : 200, headers);
  res.end(content);
}
async function route(req, res, url) {
  if (url.pathname === '/desk/publish' && req.method === 'POST') {
    published = 'R2';
    return send(res, { revision: published });
  }
  if (url.pathname === '/desk/shorten' && req.method === 'POST') {
    shortenNext = true;
    return send(res, { ready: true });
  }
  if (url.pathname === '/catalog') return send(res, describe(published));
  if (url.pathname === '/archive/current.pack') return servePack(req, res);
  const version = /^\/archive\/(R[12])\.pack$/.exec(url.pathname);
  if (version) return servePack(req, res, version[1]);
  const pathname = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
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
