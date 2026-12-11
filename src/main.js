import { config } from './config.js';
import { button, node, report, stage } from './ui.js';

const FRAME_MS=85;
const groups=[];
for(let group=0;group<2;group++) {
  const holder=node('section',{class:'sample',id:`group${group}`});
  holder.style.cssText='height:220px;position:relative';
  const canvas=node('canvas',{width:480,height:145,id:`canvas${group}`});
  canvas.style.cssText='width:min(100%,480px);background:#eef4f5';
  holder.append(canvas,node('p', {id:`caption${group}`},`样图 ${group+1}`));
  groups.push({id:group,holder,canvas,index:0,draws:0,inView:false,last:0,elapsed:0});
  stage.append(holder);
}
if(config.index===1) {
  groups[1].holder.style.marginTop='830px';
} else groups[1].holder.hidden=true;
const byHolder=new Map(groups.map(group=>[group.holder,group]));
let active=0;
let frozen=false;
let opened=true;
let rafId=0;

function isPlaying(group) {
  return opened && !frozen && !group.holder.hidden && group.inView && !document.hidden;
}
function resetClock(group) { group.last=0; group.elapsed=0; }
function update(group) {
  const next=++group.index; group.draws++;
  const ctx=group.canvas.getContext('2d');
  ctx.clearRect(0,0,480,145);
  ctx.fillStyle=group.id?'#13558d':'#147363'; ctx.fillRect((next*9)%410,20,60,80);
  ctx.fillStyle='#14262c'; ctx.font='18px sans-serif'; ctx.fillText(`样图 ${group.id+1} · ${next}`,12,130);
  document.querySelector(`#caption${group.id}`).textContent=`样图 ${group.id+1} · ${next}`;
  report(`当前 ${active+1} · ${next}`,{active,frame:next,frame0:groups[0].index,frame1:groups[1].index,draw0:groups[0].draws,draw1:groups[1].draws,opened:Number(opened),frozen:Number(frozen)});
}
function tick(now) {
  rafId=0;
  let any=false;
  for(const group of groups) {
    if(!isPlaying(group)) { resetClock(group); continue; }
    any=true;
    if(!group.last) group.last=now;
    group.elapsed+=now-group.last;
    group.last=now;
    while(group.elapsed>=FRAME_MS) {
      group.elapsed-=FRAME_MS;
      update(group);
    }
  }
  if(any) rafId=requestAnimationFrame(tick);
}
function kick() {
  if(!rafId && groups.some(isPlaying)) rafId=requestAnimationFrame(tick);
}

const observer=new IntersectionObserver(entries=>{
  for(const entry of entries) {
    const group=byHolder.get(entry.target);
    group.inView=entry.isIntersecting;
    if(!entry.isIntersecting) resetClock(group);
  }
  kick();
});
groups.forEach(group=>observer.observe(group.holder));
document.addEventListener('visibilitychange',()=>{
  groups.forEach(resetClock);
  kick();
});

button('run','打开预览',()=>{
  opened=true; frozen=false; groups[active].holder.hidden=false;
  kick();
});
button('close',config.index===3?'手工定格':'盖上预览',()=>{
  opened=false; frozen=config.index===3;
  if(!frozen)groups[active].holder.hidden=true;
  if(rafId){cancelAnimationFrame(rafId);rafId=0;}
  groups.forEach(resetClock);
  report('预览暂停',{opened:0,frozen:Number(frozen)});
});
button('change','换到另一组',()=>{
  groups[active].holder.hidden=true;
  active=1-active; groups[active].holder.hidden=false; opened=true;
  groups.forEach(resetClock);
  kick();
});
report('待观察',{active,frame0:0,frame1:0,draw0:0,draw1:0,opened:1});
kick();
