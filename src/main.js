import { config } from './config.js';
import { node, stage, button, report } from './ui.js';

const lists=[node('ol',{id:'left'}),node('ol',{id:'right'})];
for(const list of lists) {
  const box=node('div',{class:'scrollbox'}); box.append(list); stage.append(box);
}
let known=1;
let selected=0;
let shown=0;
// 单次查看锁定的修订:打开(或重开)时定格,查看途中发布新修订不影响本次;再次"打开当前段"才切换
let pinned=null;
const windows=[[84,196],[160,240],[1280,1397],[100,220],[190,320]];
// 档案索引:行数与每行字节数,用于把行区间换算成字节 Range;同时同步服务端当前发布修订
const indexMeta=fetch('/api/index').then(async response=>{
  const meta=await response.json();
  known=meta.revision;
  return meta;
}).catch(()=>({revision:1,count:Infinity,stride:128}));
button('publish','模拟新修订',async()=>{
  known=(await (await fetch('/api/publish')).json()).revision;
  report(`当前发布 R${known}`,{published:known});
});
async function download(begin,end,part=0,slow=false) {
  const revision=config.index===1?1:(pinned??known);
  const { count=Infinity, stride=128 }=await indexMeta;
  const startAt=config.index===0?begin-1:begin;
  const stop=config.index===2?end-1:end;
  // 只取本次行窗口对应的字节区间,不再整档下载
  const first=Math.max(0,startAt);
  const last=Math.min(count,stop)-1;
  let rows=[];
  if(first<=last) {
    const response=await fetch('/api/archive?revision='+revision+'&slow='+Number(slow),
      { headers:{ Range:`bytes=${first*stride}-${(last+1)*stride-1}` } });
    const text=await response.text();
    const lines=text.trimEnd().split('\n').filter(Boolean);
    // 206 时服务端已按字节切好;个别不支持 Range 的回退为整档,则在本地切片
    rows=(response.status===206?lines:lines.slice(first,last+1)).map(row=>row.trim());
  }
  const result=rows;
  const target=config.index===3?lists[0]:lists[part];
  target.replaceChildren(...result.map(row=>node('li',{},row)));
  shown++;
  report(`已展示 ${shown} 段（R${revision}）`,{begin:result[0]?.split('|')[0],end:result.at(-1)?.split('|')[0],shown,known,revision});
}
button('run','打开当前段',()=>{
  pinned=known;
  const [begin,end]=windows[config.index];
  if(config.index===3) {
    download(begin,end,0,true);download(begin+60,end+60,1);
  } else if(config.index===4) {
    download(begin,(begin+end)>>1,0);setTimeout(()=>download((begin+end)>>1,end,1,true),400);
  } else download(begin+selected*15,end+selected*15);
});
button('change','切到相邻段',()=>{selected=1-selected; const [begin,end]=windows[config.index]; download(begin+selected*15,end+selected*15);});
report('档案索引已知',{published:1,shown:0});
indexMeta.then(meta=>report('档案索引已知',{published:meta.revision,shown:0}));
