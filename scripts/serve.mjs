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
  const file = resolve(root, '.' + pathname);
  if (!file.startsWith(root + sep)) return send(res, 'Not found', 404, 'text/plain');
  let info;
  try { info = await stat(file); }
  catch { return send(res, 'Not found', 404, 'text/plain'); }
  if (!info.isFile()) return send(res, 'Not found', 404, 'text/plain');
  const type = types[extname(file)] ?? 'application/octet-stream';
  if (pathname.endsWith('.pack')) {
    const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '');
    let [start, end] = range ? range.slice(1).map(Number) : [0, info.size - 1];
    if (start > end || start >= info.size) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + info.size });
      return res.end();
    }
    end = Math.min(end, info.size - 1);
    const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1, 'Cache-Control': 'no-store' };
    if (range) headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`;
    res.writeHead(range ? 206 : 200, headers);
    return createReadStream(file, { start, end }).pipe(res);
  }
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
