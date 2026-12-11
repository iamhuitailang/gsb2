import { config } from './config.js';
import { node, stage, button, report } from './ui.js';

const lists=[node('ol',{id:'left'}),node('ol',{id:'right'})];
for(const list of lists) {
  const box=node('div',{class:'scrollbox'}); box.append(list); stage.append(box);
}
let known=1;
let selected=0;
let shown=0;
const windows=[[84,196],[160,240],[1280,1397],[100,220],[190,320]];
button('publish','模拟新修订',async()=>{
  known=(await (await fetch('/api/publish')).json()).revision;
  report(`当前发布 R${known}`,{published:known});
});
let stridePromise;
function getStride() {
  stridePromise ??= fetch('/api/index').then(r=>r.json()).then(info=>info.stride);
  return stridePromise;
}
// 按修订分桶的已取行缓存，以及同修订下载的串行链：重叠行只在网络上传输一次
const stores=new Map();
let chain=Promise.resolve();
async function fill(store,revision,begin,end,slow) {
  // 只在 [begin,end) 窗口内找连续缺口，窗口外的行不影响本次判断
  let missBegin=begin;
  while(missBegin<end&&store.rows[missBegin]!==undefined) missBegin++;
  if(missBegin===end) return;
  let missEnd=missBegin+1;
  while(missEnd<end&&store.rows[missEnd]===undefined) missEnd++;
  const stride=await getStride();
  const response=await fetch('/api/archive?revision='+revision+'&slow='+Number(slow),{
    headers:{Range:`bytes=${missBegin*stride}-${missEnd*stride-1}`}
  });
  if(response.status!==206) {
    const all=(await response.text()).trimEnd().split('\n').map(row=>row.trim());
    all.forEach((row,i)=>{store.rows[i] ??= row;});
    return;
  }
  const text=await response.text();
  const match=/bytes (\d+)-(\d+)\//.exec(response.headers.get('Content-Range')??'');
  const first=match?Number(match[1])/stride:missBegin;
  text.split('\n').filter(Boolean).forEach((row,i)=>{store.rows[first+i]=row.trim();});
}
async function download(begin,end,part=0,slow=false) {
  const revision=config.index===1?1:known;
  const startAt=config.index===0?begin-1:begin;
  const stop=config.index===2?end-1:end;
  if(!stores.has(revision)) stores.set(revision,{rows:[]});
  const store=stores.get(revision);
  // 串行化同一时刻的相邻窗口请求：首个请求补齐后，重叠部分直接命中缓存
  chain=chain.then(()=>fill(store,revision,startAt,stop,slow));
  await chain;
  const result=store.rows.slice(startAt,stop);
  const target=lists[part];
  target.replaceChildren(...result.map(row=>node('li',{},row)));
  shown++;
  report(`已展示 ${shown} 段（R${revision}）`,{begin:result[0]?.split('|')[0],end:result.at(-1)?.split('|')[0],shown,known,revision});
}
button('run','打开当前段',()=>{
  const [begin,end]=windows[config.index];
  if(config.index===3) {
    download(begin,end,0,true);download(begin+60,end+60,1);
  } else if(config.index===4) {
    download(begin,(begin+end)>>1,0);setTimeout(()=>download((begin+end)>>1,end,1,true),400);
  } else download(begin+selected*15,end+selected*15);
});
button('change','切到相邻段',()=>{selected=1-selected; const [begin,end]=windows[config.index]; download(begin+selected*15,end+selected*15);});
report('档案索引已知',{published:1,shown:0});
