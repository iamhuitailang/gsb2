import { createServer } from 'node:http';
import { appendFileSync, readFileSync } from 'node:fs';

const initialCount = 680000;
const journal = process.env.JOURNAL ?? 'journal.ndjson';
const rows = Array.from({length: initialCount}, (_, i) => ({seq: i + 1, edit: `第${i + 1}次修订`, page: i % 37}));
try {
  const saved = readFileSync(journal, 'utf8').trim();
  if (saved) for (const line of saved.split('\n')) rows.push(JSON.parse(line));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
const send = (res, code, body) => res.writeHead(code, {'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(body));
function integer(url, key, fallback) {
  const raw = url.searchParams.get(key);
  if (raw === null) return fallback;
  if (!/^(0|[1-9]\d*)$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new Error('参数无效');
  return Number(raw);
}

async function respond(req, res) {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && url.pathname === '/history') {
    const after = integer(url, 'after', 0);
    const size = integer(url, 'limit', 32);
    if (size < 1 || size > 128 || after > rows.length) return send(res, 400, {error:'游标或页大小超出范围'});
    const through = rows.length;
    const page = rows.filter(row => row.seq > after).slice(0, size);
    const next = page.at(-1)?.seq ?? after;
    return send(res, 200, {through, next, done: next === through, rows: page});
  }
  if (req.method === 'POST' && url.pathname === '/edits') {
    let body = '';
    for await (const part of req) {
      body += part;
      if (body.length > 8192) return send(res, 413, {error:'修改内容过长'});
    }
    const value = JSON.parse(body);
    if (typeof value.edit !== 'string' || !value.edit || !Number.isInteger(value.page)) return send(res, 400, {error:'修改内容无效'});
    const row = {seq: rows.length + 1, edit: value.edit, page: value.page};
    appendFileSync(journal, JSON.stringify(row)+'\n');
    rows.push(row);
    return send(res, 201, row);
  }
  send(res, 404, {error:'没有这个接口'});
}
createServer((req,res) => {
  respond(req,res).catch(error => send(res, 400, {error:error.message}));
}).listen(Number(process.env.PORT ?? 4173),'127.0.0.1', function () {
  console.log(`http://127.0.0.1:${this.address().port}`);
});
