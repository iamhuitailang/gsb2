import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { gzipSync } from 'node:zlib';

const root = resolve('dist');
const wait = milliseconds => new Promise(done => setTimeout(done, milliseconds));
const contentType = { '.html':'text/html; charset=utf-8', '.js':'text/javascript', '.mjs':'text/javascript',
  '.json':'application/json', '.svg':'image/svg+xml', '.css':'text/css', '.wav':'audio/wav', '.woff2':'font/woff2' };

function reply(res, status, data, headers = {}) {
  const body = Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data));
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Content-Length': body.length, ...headers });
  res.end(body);
}

const pattern = [10, 12, null, 17, 18, 19, null, 25];
const correction = { id: 3, value: 14 };

async function family(req, res, url) {
  if (req.method !== 'GET' || url.pathname !== '/api/samples') return;
  const revision = url.searchParams.get('revision') ?? 'original';
  if (!['original', 'supplement', 'withdrawn'].includes(revision)) {
    return reply(res, 404, { message: '该修订不存在' });
  }
  const size = url.searchParams.get('scope') === 'small' ? pattern.length : 13800;
  const rows = Array.from({ length: size }, (_, index) => ({
    id: index + 1,
    value: pattern[index % pattern.length],
  }));
  if (revision === 'supplement') rows[correction.id - 1] = correction;
  // The chemistry lab certifies a supplemental reading more slowly than a withdrawal.
  await wait(revision === 'supplement' ? 630 : 45);
  reply(res, 200, { revision, rows });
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
