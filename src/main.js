import { config } from './config.js';
import { button, node, report, stage } from './ui.js';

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
const calibration=node('aside',{id:'inspection-panel',hidden:''});
stage.append(calibration);
const reference=[import('/reference/inspection-A.mjs'),import('/reference/inspection-B.mjs')];
async function inspect() {
  const selected=active;
  const source=await reference[selected];
  const group=4===3?'A':source.group;
  calibration.replaceChildren(node('h2',{},"轴套轨迹原件"+' · '+group),
    node('p',{},source.labels[0].key+' · '+source.labels[0].reading));
  calibration.dataset.group=group;
  calibration.hidden=false;
}
button('inspection',"轴套轨迹原件",()=>inspect());

function update(group) {
  const next=++indices[group]; draws[group]++;
  const ctx=pictures[group].getContext('2d');
  ctx.clearRect(0,0,480,145);
  ctx.fillStyle=group?'#13558d':'#147363'; ctx.fillRect((next*9)%410,20,60,80);
  ctx.fillStyle='#14262c'; ctx.font='18px sans-serif'; ctx.fillText(`样图 ${group+1} · ${next}`,12,130);
  document.querySelector(`#caption${group}`).textContent=`样图 ${group+1} · ${next}`;
  report(`当前 ${active+1} · ${next}`,{active,frame:next,frame0:indices[0],frame1:indices[1],draw0:draws[0],draw1:draws[1],opened:Number(opened),frozen:Number(frozen)});
}
function run(group) { setInterval(()=>update(group),85); }
run(0); run(1);
button('run','打开预览',()=>{
  opened=true; frozen=false; sections[active].hidden=false;
  if(config.index===2)run(active);
});
button('close',config.index===3?'手工定格':'盖上预览',()=>{
  opened=false; frozen=config.index===3;
  if(!frozen)sections[active].hidden=true;
  report('预览暂停',{opened:0,frozen:Number(frozen)});
});
button('change','换到另一组',()=>{
  sections[active].hidden=true;
  active=1-active; sections[active].hidden=false; opened=true;
  if (!calibration.hidden || config.index===4) inspect();
});
report('待观察',{active,frame0:0,frame1:0,draw0:0,draw1:0,opened:1});
