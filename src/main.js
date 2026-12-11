import './inspection.js';
import { config } from './config.js';
import { button, node, report, stage } from './ui.js';

const results=node('pre',{id:'ledger'});
stage.append(results);
let current='A'; let complete=0; let counter=0; let operation;
const session=Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,8);
async function post(url,body) {
  const reply=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  return {ok:reply.ok,...await reply.json()};
}
async function ledger() {
  const record=await (await fetch('/api/ledger')).json();
  results.textContent=JSON.stringify(record.items);
  report(`当前 ${current} · 已落盘 ${record.items.length}`,{current,complete,count:record.items.length});
}
async function lookup(key) {
  const response=await fetch(`/api/result?key=${key}`);
  const result=await response.json();
  results.textContent=`当前 ${current} · ${result.key} · ${response.ok?'成功':'失败'}`;
  report(results.textContent,{current,lookupKey:result.key,lookupResult:response.ok?'ok':'error',complete:++complete});
}
async function save() {
  const key=current;
  operation='attempt-'+session+'-'+(++counter);
  const result=await post('/api/write',{keys:config.index===3?['A','B']:[key], key, operation});
  if (config.index===1) {
    await Promise.all(Array.from({length:4},()=>lookup(key)));
    return;
  }
  complete++;
  report(result.failed?.length?`未写入 ${result.failed.join('、')}`:'回执已到',{complete,returned:key});
  await ledger();
}
button('run','确认当前记录',()=>save());
button('change','切到另一记录',()=>{current=current==='A'?'B':'A';report(`当前 ${current}`,{current});});
button('cancel','取消确认',async()=>{
  if(!operation){report('草稿仍在',{cancelled:1});return;}
  const reply=await post('/api/cancel',{operation});
  await ledger();
  report(reply.ok?'草稿仍在':'已确认，成功材料保留',{cancelled:reply.ok?1:0});
});
button('retry','补试未确认',async()=>{
  if(config.index===3) {
    const id=operation;
    await Promise.all([post('/api/write',{key:'A',operation:id}),post('/api/write',{key:'B',operation:id})]);
    complete++; await ledger();
  } else save();
});
button('uncertain','确认后模拟丢回执',async()=>{
  await post('/api/write',{key:current,operation:operation='attempt-'+session+'-'+(++counter),lose:true});
  report('未获得回执',{uncertain:1});
});
button('lookup','复查',()=>lookup(current));
report('等待签认',{current,count:0,complete:0});
