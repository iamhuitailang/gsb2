import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const files = new Map([['/', ['index.html', 'text/html']], ['/app.mjs', ['app.mjs', 'text/javascript']]]);
createServer(async (request, response) => {
  const asset = files.get(new URL(request.url, 'http://localhost').pathname);
  if (!asset) return response.writeHead(404).end();
  const [name, type] = asset;
  response.writeHead(200, {'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store'});
  response.end(await readFile(new URL(name, import.meta.url)));
}).listen(Number(process.env.PORT ?? 4173), '127.0.0.1', function () {
  console.log(`http://127.0.0.1:${this.address().port}`);
});
