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





const ledger = [];
const cancelled = new Set();
let failedB = false;
async function readJson(req) {
  const bytes=[];
  for await (const chunk of req) bytes.push(chunk);
  return JSON.parse(Buffer.concat(bytes).toString('utf8') || '{}');
}
async function family(req,res,url) {
  if (url.pathname === '/api/ledger') return reply(res,200,{items:ledger});
  if (url.pathname === '/api/cancel' && req.method==='POST') {
    const body=await readJson(req); if (ledger.some(x=>x.operation===body.operation)) return reply(res,409,{message:'已确认'});
    cancelled.add(body.operation); return reply(res,200,{message:'已取消'});
  }
  if (url.pathname === '/api/result') {
    const key=get(url,'key','A'); await wait(key==='A'?360:540);
    if(config.index===4 && key==='B')return reply(res,503,{key,message:'未确认'});
    return reply(res,200,{key,ok:true});
  }
  if (url.pathname !== '/api/write' || req.method!=='POST') return;
  const body=await readJson(req);
  const groups=Array.isArray(body.keys)?body.keys:[body.key];
  const confirmed=[]; const failed=[];
  await wait(groups.includes('A')?460:230);
  for(const key of groups) {
    if (cancelled.has(body.operation) || (config.index===3 && key==='B' && !failedB)) {
      if (key==='B')failedB=true;
      failed.push(key); continue;
    }
    const hit=body.dedup && ledger.find(x=>x.key===key&&x.operation===body.operation);
    if(!hit)ledger.push({key,operation:body.operation});
    confirmed.push(key);
  }
  if (body.lose) return reply(res,502,{message:'未收到写入回执'});
  return reply(res,200,{confirmed,failed});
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
