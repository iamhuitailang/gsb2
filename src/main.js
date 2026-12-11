import './inspection.js';
import { config } from './config.js';
import { button, node, report, stage } from './ui.js';

const SAMPLE_MS=85; // 每帧 85 毫秒，约 11.8 帧/秒，落在 10–14 帧每秒
const sections=[];
const draws=[0,0];
const indices=[0,0];
const pictures=[];
for(let group=0;group<2;group++) {
  const holder=node('section',{class:'sample',id:`group${group}`});
  holder.style.cssText='height:220px;position:relative';
  const canvas=node('canvas',{width:480,height:145,id:`canvas${group}`});
  canvas.style.cssText='width:min(100%,480px);background:#eef4f5';
  holder.append(canvas,node('p', {id:`caption${group}`},`样图 ${group+1}`));
  sections.push(holder); pictures.push(canvas); stage.append(holder);
}
if(config.index===1) {
  sections[1].style.marginTop='830px';
} else sections[1].hidden=true;
let active=0;
let frozen=false;
let opened=true;
let focused=true;
// 被覆盖(hidden)或滚出视口都不算露出，露出状态由 IntersectionObserver 维护
const shown=sections.map(()=>false);
function baseReady() {
  return opened && !frozen && focused && !document.hidden;
}
// 每组各自一条单一定时器接力：播放时不补帧、不堆叠定时器。
// 旧版用 setInterval 且每次“打开预览”再挂一条，连点后定时器越积越多，
// 节奏越开越快、两组画面也互相串画。现在开关都先清旧定时器，节奏恒定。
const loops=sections.map((section,group)=>{
  let timer=0;
  function playing() { return baseReady() && shown[group] && !sections[group].hidden; }
  function stop() { if(timer) { clearTimeout(timer); timer=0; } }
  function schedule() { stop(); if(playing()) timer=setTimeout(tick,SAMPLE_MS); }
  function tick() { timer=0; if(!playing()) return; update(group); schedule(); }
  return { start:schedule, stop, playing };
});
function update(group) {
  const next=++indices[group]; draws[group]++;
  const ctx=pictures[group].getContext('2d');
  ctx.clearRect(0,0,480,145);
  ctx.fillStyle=group?'#13558d':'#147363'; ctx.fillRect((next*9)%410,20,60,80);
  ctx.fillStyle='#14262c'; ctx.font='18px sans-serif'; ctx.fillText(`样图 ${group+1} · ${next}`,12,130);
  document.querySelector(`#caption${group}`).textContent=`样图 ${group+1} · ${next}`;
  report(`当前 ${active+1} · ${next}`,{active,frame:next,frame0:indices[0],frame1:indices[1],draw0:draws[0],draw1:draws[1],opened:Number(opened),frozen:Number(frozen),focused:Number(focused)});
}
function refresh() {
  for(const loop of loops) { if(loop.playing()) loop.start(); else loop.stop(); }
}
function pause(note) {
  for(const loop of loops) loop.stop();
  report(note,{active,frame0:indices[0],frame1:indices[1],draw0:draws[0],draw1:draws[1],opened:Number(opened),frozen:Number(frozen),focused:Number(focused)});
}
const observer=new IntersectionObserver(entries=>{
  for(const entry of entries) {
    const group=sections.indexOf(entry.target);
    shown[group]=entry.isIntersecting && !sections[group].hidden;
    if(shown[group]) loops[group].start(); else loops[group].stop();
  }
},{threshold:0});
sections.forEach(section=>observer.observe(section));
// 失焦或切到后台时画面不自行更新，回到页面后按原节奏恢复
window.addEventListener('blur',()=>{ focused=false; pause('预览暂停'); });
window.addEventListener('focus',()=>{ focused=true; refresh(); });
document.addEventListener('visibilitychange',()=>{
  if(document.hidden)pause('预览暂停');
  else refresh();
});
button('run','打开预览',()=>{
  opened=true; frozen=false; sections[active].hidden=false;
  loops[active].start();
});
button('close',config.index===3?'手工定格':'盖上预览',()=>{
  opened=false; frozen=config.index===3;
  if(!frozen)sections[active].hidden=true;
  pause('预览暂停');
});
button('change','换到另一组',()=>{
  // 先停掉全部接力定时器，再切方向；新组从自己的下一帧开始画，
  // 不会把另一方向的帧画进来，也不会叠加定时器改变节奏。
  for(const loop of loops) loop.stop();
  sections[active].hidden=true;
  active=1-active; sections[active].hidden=false; opened=true; frozen=false;
  document.body.dataset.group=active===1?'B':'A';
  document.dispatchEvent(new CustomEvent('paper:group-change'));
  refresh();
});
document.body.dataset.group='A';
report('待观察',{active,frame0:0,frame1:0,draw0:0,draw1:0,opened:1,frozen:0,focused:Number(focused)});
refresh();
