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
  if (url.pathname !== '/api/notice') return;
  const edition=get(url,'edition','A');
  await wait(edition==='A'?700:140);
  return reply(res,200,{edition,revision:2,text:edition+' 卷 · 扩展说明 · 样本 K-17 · 二次核对完成 · 正面方向以本批刻线为准',width:edition==='A'?640:440,height:edition==='A'?240:340});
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
