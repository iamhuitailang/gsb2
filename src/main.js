import { config } from './config.js';
import { button, node, report, stage } from './ui.js';

const results=node('pre',{id:'ledger'});
stage.append(results);
let current='A'; let complete=0; let counter=0;
const operations={};
function operationFor(key) {
  if(!operations[key]) operations[key]='attempt-'+(++counter);
  return operations[key];
}
async function post(url,body) {
  const reply=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  return {ok:reply.ok,...await reply.json()};
}
async function ledger() {
  const record=await (await fetch('/api/ledger')).json();
  results.textContent=JSON.stringify(record.items);
  return record.items;
}
async function lookup(key) {
  const response=await fetch(`/api/result?key=${key}`);
  const result=await response.json();
  return {key:result.key??key, ok:response.ok};
}
async function save(key=current) {
  const operation=operationFor(key);
  const result=await post('/api/write',{keys:config.index===3?['A','B']:[key], key, operation, dedup:true});
  if (config.index===3) {
    complete++;
    const items=await ledger();
    report(result.failed?.length?`未写入 ${result.failed.join('、')}`:'回执已到',{current,key,complete,returned:key,count:items.length});
    return;
  }
  if (!result.ok || result.failed?.includes(key)) {
    const items=await ledger();
    report(`${key} 未确认 · 已落盘 ${items.length}`,{current,key,confirmed:'no',complete,count:items.length});
    return;
  }
  const final=await lookup(key);
  const items=await ledger();
  complete++;
  const done=final.ok && items.some(x=>x.key===key);
  report(`${key} ${done?'已确认':'待复查'} · 已落盘 ${items.length}`,
    {current,key,lookupKey:final.key,lookupResult:final.ok?'ok':'error',confirmed:done?'yes':'no',complete,count:items.length});
}
button('run','确认当前记录',()=>save());
button('change','切到另一记录',()=>{current=current==='A'?'B':'A';report(`当前 ${current}`,{current});});
button('cancel','取消确认',async()=>{
  const key=current; const id=operations[key];
  if(id) {
    const answer=await post('/api/cancel',{operation:id});
    if(answer.ok) delete operations[key];
    report(answer.ok?'草稿仍在':answer.message??'已确认',{current,key,cancelled:answer.ok?1:0});
  } else report('草稿仍在',{current,key,cancelled:1});
  await ledger();
});
button('retry','补试未确认',async()=>{
  if(config.index===3) {
    await Promise.all([post('/api/write',{key:'A',operation:operationFor('A'),dedup:true}),post('/api/write',{key:'B',operation:operationFor('B'),dedup:true})]);
    complete++; await ledger();
  } else await save();
});
button('uncertain','确认后模拟丢回执',async()=>{
  const key=current;
  await post('/api/write',{key,operation:operationFor(key),lose:true,dedup:true});
  report(`${key} 未获得回执`,{current,key,uncertain:1});
});
button('lookup','复查',async()=>{
  const key=current;
  const final=await lookup(key);
  const items=await ledger();
  const done=final.ok && items.some(x=>x.key===key);
  report(`${key} ${done?'已确认':'未确认'} · 已落盘 ${items.length}`,
    {current,key,lookupKey:final.key,lookupResult:final.ok?'ok':'error',confirmed:done?'yes':'no',count:items.length});
});
ledger().then(items=>report(items.length?`已恢复 ${items.length} 条落盘记录`:'等待签认',{current,count:items.length,complete:0}));
