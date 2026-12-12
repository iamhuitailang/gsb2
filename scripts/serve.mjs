import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import { routes } from './service.mjs';

const root = resolve('dist');
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};
const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

function send(req, res, status, type, body, headers = {}) {
  // 304 不得携带正文或 Content-Length。
  if (status === 304) {
    res.writeHead(status, {'Cache-Control': 'no-cache', 'Vary': 'Accept-Encoding', ...headers});
    res.end();
    return;
  }
  const source = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const compress = source.length > 500 && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '')
    && /^(text|application\/json|image\/svg)/.test(type);
  const encoded = compress ? gzipSync(source) : source;
  res.writeHead(status, {
    'Content-Type': type,
    'Content-Length': encoded.length,
    'Cache-Control': 'no-cache',
    'Vary': 'Accept-Encoding',
    ...(compress && { 'Content-Encoding': 'gzip' }),
    ...headers,
  });
  res.end(req.method === 'HEAD' ? undefined : encoded);
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (Object.hasOwn(routes, url.pathname)) {
      const response = await routes[url.pathname](url, req);
      await wait(response.delay ?? 0);
      send(req, res, response.status ?? 200, 'application/json; charset=utf-8',
        JSON.stringify(response.data), response.headers);
      return;
    }
    const path = resolve(root, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
    if (!path.startsWith(root + sep)) {
      send(req, res, 404, 'text/plain', 'Not found');
      return;
    }
    let file;
    try { file = await readFile(path); }
    catch {
      if (url.pathname.startsWith('/api/') || extname(path)) {
        send(req, res, 404, 'text/plain', 'Not found');
        return;
      }
      file = await readFile(resolve(root, 'index.html'));
      send(req, res, 200, types['.html'], file);
      return;
    }
    send(req, res, 200, types[extname(path)] ?? 'application/octet-stream', file);
  } catch {
    send(req, res, 500, 'text/plain', 'Unable to serve request');
  }
}).listen(Number(process.env.PORT ?? 4173), '127.0.0.1', function () {
  console.log('http://127.0.0.1:' + this.address().port);
});
