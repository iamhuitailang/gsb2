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



async function family(req,res,url) {
  if (url.pathname !== '/api/feed') return;
  const seq = Number(get(url,'after','0'));
  const continued = get(url,'resume') === '1';
  const count = 7800;
  const records = Array.from({length:count},(_,i)=> ({id:i+1,text:`样-${String(i+1).padStart(4,'0')}-刻`,revision:1,value:(i*19+7)%111}));
  if (config.index === 1) {
    const gap = records.find(row => row.id === 349);
    if (!continued) {
      records.splice(records.indexOf(gap), 1);
      records.length = 900;
      records.splice(410, 0, { ...records[40] }, { ...records[130] });
    } else {
      records.splice(records.indexOf(gap), 1);
      records.splice(780, 0, gap);
    }
  }
  if (config.index === 4) records.splice(4300,0,{...records[55],revision:3,value:707},{...records[55],revision:2,value:505});
  let feed = records.filter(row=>row.id>seq);
  if (config.index === 3 && continued && !seq) feed=feed.slice(500);
  if (config.index === 3 && !continued) feed=feed.slice(0,800);
  if (config.index === 2) feed.splice(210,0,null);
  const pieces = feed.map(row => row===null ? '@@ 此条不完整\n' : JSON.stringify(row)+'\n');
  const content = Buffer.from(pieces.join('').trimEnd());
  res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','Cache-Control':'no-store'});
  if (config.index === 0 && !seq) {
    const at = content.indexOf(Buffer.from('样')) + 1;
    res.write(content.subarray(0,at)); await wait(75);
    if (res.destroyed) return;
    res.write(content.subarray(at,at+16384));
    for (let start=at+16384;start<content.length&&!res.destroyed;start+=16384) { await wait(9); res.write(content.subarray(start,start+16384)); }
  } else {
    for (let start=0;start<content.length&&!res.destroyed;start+=16384) { res.write(content.subarray(start,start+16384)); await wait(9); }
  }
  if (config.index === 3 && !continued) { res.addTrailers({'X-Retry-From':'800'}); }
  if (config.index === 1 && !continued) { await wait(55); res.destroy(); return; }
  res.end();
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
