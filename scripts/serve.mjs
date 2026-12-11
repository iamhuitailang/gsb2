import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import { config } from '../src/config.js';

const root = resolve('dist');
const wait = milliseconds => new Promise(done => setTimeout(done, milliseconds));
const contentType = { '.html':'text/html; charset=utf-8', '.js':'text/javascript', '.mjs':'text/javascript',
  '.json':'application/json', '.svg':'image/svg+xml', '.css':'text/css', '.wav':'audio/wav', '.woff2':'font/woff2' };

function reply(res, status, data, headers = {}) {
  const body = Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data));
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Content-Length': body.length, ...headers });
  res.end(body);
}

function get(url, key, fallback = '') { return url.searchParams.get(key) ?? fallback; }

let archiveRevision = 1;
const archives = new Map();
function archiveFile(revision) {
  if (!archives.has(revision)) archives.set(revision, Buffer.from(Array.from({ length: 1397 }, (_, i) =>
    `${String(i + 1).padStart(4, '0')}|R${revision}|${(i * 37 + revision * 19) % 971}|`.padEnd(127, ' ') + '\n').join('')));
  return archives.get(revision);
}
async function family(req, res, url) {
  if (url.pathname === '/api/publish') return reply(res, 200, {revision:++archiveRevision});
  if (url.pathname === '/api/index') return reply(res, 200, {revision:archiveRevision, count:1397, stride:128});
  if (url.pathname !== '/api/archive') return;
  const revision = Math.min(archiveRevision,Math.max(1,Number(get(url,'revision',String(archiveRevision)))));
  const file = archiveFile(revision);
  const headers = { 'ETag': `"archive-r${revision}"`, 'Accept-Ranges':'bytes', 'Content-Type':'application/octet-stream' };
  if (req.headers['if-none-match'] === headers.ETag) return reply(res, 304, Buffer.alloc(0), headers);
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (get(url,'slow') === '1') await wait(450);
  if (!range) return reply(res, 200, file, headers);
  let begin = range[1] ? Number(range[1]) : Math.max(0,file.length - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(file.length - 1,Number(range[2])) : file.length - 1;
  if (begin > end || begin >= file.length) return reply(res, 416, {}, { 'Content-Range': `bytes */${file.length}` });
  return reply(res, 206, file.subarray(begin, end + 1), { ...headers, 'Content-Range': `bytes ${begin}-${end}/${file.length}` });
}






async function route(req,res) {
  const url=new URL(req.url,'http://localhost');
  if (url.pathname.startsWith('/api/')) {
    await family(req,res,url);
    if (!res.headersSent) reply(res,404,{message:'找不到记录'});
    return;
  }
  const relative=url.pathname==='/'?'/index.html':decodeURIComponent(url.pathname);
  const file=resolve(root,'.'+relative);
  if(!file.startsWith(root+sep))return reply(res,404,{message:'找不到资源'});
  let body;
  try { body=await readFile(file); } catch (error) { if(error.code==='ENOENT')return reply(res,404,{}); throw error; }
  const mime=contentType[extname(file)] ?? 'application/octet-stream';
  const headers={'Content-Type':mime,'Cache-Control':'no-cache','Vary':'Accept-Encoding'};
  if (/^(text\/|application\/(javascript|json))/.test(mime)&&/gzip/.test(req.headers['accept-encoding']??'')) {
    body=gzipSync(body); headers['Content-Encoding']='gzip';
  }
  reply(res,200,body,headers);
}
createServer((req,res)=>{
  route(req,res).catch(error=>{
    console.error(error.message);
    if(!res.headersSent)reply(res,500,{message:'现场数据读取失败'});
    else res.destroy();
  });
}).listen(Number(process.env.PORT ?? 4173),'127.0.0.1',function(){
  console.log(`http://127.0.0.1:${this.address().port}`);
});
