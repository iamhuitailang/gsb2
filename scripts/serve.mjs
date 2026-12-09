import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { gzipSync } from 'node:zlib';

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
async function route(req, res, url) {
  let pathname = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
  const sample = ['0', '1', '2'].includes(url.searchParams.get('sample')) ? url.searchParams.get('sample') : '0';
  const side = url.searchParams.get('side') === 'back' ? 'back' : 'front';
  const zoom = url.searchParams.get('zoom') === '2' ? '2' : '1';
  if (pathname === '/sample-small.png' || pathname === '/sample-wide.png') {
    pathname = '/samples/' + pathname.slice(8, -4) + '-' + sample + '-' + side + '-' + zoom + '.png';
  }
  const file = resolve(root, '.' + pathname);
  if (!file.startsWith(root + sep)) return send(res, 'Not found', 404, 'text/plain');
  let info;
  try { info = await stat(file); }
  catch { return send(res, 'Not found', 404, 'text/plain'); }
  if (!info.isFile()) return send(res, 'Not found', 404, 'text/plain');
  if (url.pathname.startsWith('/sample-')) await wait(Number(url.searchParams.get('sample')) === 1 ? 305 : 35);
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
