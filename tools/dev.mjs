/**
 * 零依赖开发服务器：
 * - /dist/web/* 提供 tsc 编译后的浏览器 JS（见 tsconfig.web.json）
 * - 其余路径托管 public/ 静态资源
 * 类型检查与自动化测试：npm test（tsc --noEmit + node:test）。
 */
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = join(root, 'public');
const PORT = Number(process.env.PORT ?? 5173);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function safeUnder(base, target) {
  const resolvedBase = resolve(base);
  const resolvedTarget = resolve(target);
  return resolvedTarget === resolvedBase || resolvedTarget.startsWith(resolvedBase + sep);
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://localhost:${PORT}`);
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === '/') pathname = '/index.html';

    // /dist/* 读编译产物（去掉前导斜杠后直接拼到仓库根）；其余按 public 静态资源处理
    const isDist = pathname.startsWith('/dist/');
    const base = isDist ? root : publicDir;
    const filePath = join(base, pathname.slice(1));
    if (!safeUnder(base, filePath)) {
      res.writeHead(403).end('forbidden');
      return;
    }
    const body = await readFile(filePath);
    res.writeHead(200, { 'content-type': MIME[extname(filePath)] ?? 'application/octet-stream' });
    res.end(body);
  } catch (err) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(`404: ${err.code === 'ENOENT' ? req.url : err.message}`);
  }
});

server.listen(PORT, () => {
  console.log(`纸偶走位图开发服务器：http://localhost:${PORT}`);
  console.log('浏览器代码由 tsconfig.web.json 编译到 dist/web；改动后执行 npm run build:web（或 npm run watch:web）。');
});
