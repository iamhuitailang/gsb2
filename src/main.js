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
const archives=new Map();
button('publish','模拟新修订',async()=>{
  known=(await (await fetch('/api/publish')).json()).revision;
  report(`当前发布 R${known}`,{published:known});
});
async function archive(revision,slow) {
  const cached=archives.get(revision);
  const headers={};
  if(cached) headers['If-None-Match']=cached.etag;
  const response=await fetch('/api/archive?revision='+revision+'&slow='+Number(slow),{headers});
  if(response.status===304&&cached) return cached.lines;
  const lines=(await response.text()).trimEnd().split('\n');
  const etag=response.headers.get('ETag');
  if(response.ok&&etag) archives.set(revision,{etag,lines});
  return lines;
}
async function download(begin,end,part=0,slow=false) {
  const revision=known;
  const all=await archive(revision,slow);
  const startAt=config.index===0?begin-1:begin;
  const stop=config.index===2?end-1:end;
  const result=all.slice(startAt,stop).map(row=>row.trim());
  const target=config.index===3?lists[0]:lists[part];
  target.replaceChildren(...result.map(row=>node('li',{},row)));
  target.dataset.revision=revision;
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
