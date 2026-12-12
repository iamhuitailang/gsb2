import { syncInspection } from './inspection.js';
import { config } from './config.js';
import { session } from './state.js';
import { node, stage, button, report } from './ui.js';

const panel=node('section',{id:'panel',hidden:''});
stage.append(node('p',{},'当前记录号 K-17'),panel);
let active=false;
let previous;
let volume;
let wanted;
const images=['narrow','wide'].map(name=>`/reference/${name}.svg`);
if(config.index===0) {
  previous=import('/reference/ticket-A.mjs');
  import('/reference/ticket-B.mjs').catch(()=>{});
} else if(config.index===1) {
  document.head.append(node('link',{rel:'stylesheet',href:'/reference/gauge.css'}));
} else if(config.index===2) {
  for(const url of images) { const image=new Image(); image.src=url; }
} else if(config.index===3) {
  volume={};
} else {
  document.head.append(node('link',{rel:'preload',href:'/reference/review.woff2',as:'font',crossorigin:'anonymous'}));
  document.head.append(node('style',{},'@font-face{font-family:Inspection;src:url(/reference/review.woff2)}.proof{font:28px Inspection,monospace;width:8em}'));
}
function stopTones(except) {
  if(config.index!==3) return;
  for(const [name,audio] of Object.entries(volume)) {
    if(name!==except) audio.pause();
  }
}
async function show() {
  const current=session.current;
  if(config.index===0) {
    const source=await previous;
    panel.replaceChildren(node('p',{id:'sample','data-sample':'A'},source.text),node('p',{},source.samples[0].stamp));
  } else if(config.index===1) {
    panel.replaceChildren(node('p',{id:'sample',class:'short'},current==='A'?'短牙规形':'长牙规形'));
  } else if(config.index===2) {
    const image=node('img',{id:'sample',src:images[0],alt:'样张窄幅',width:'280',height:'90'});
    panel.replaceChildren(image);
  } else if(config.index===3) {
    const name=current==='A'?'low':'high';
    const audio=volume[name]??=new Audio(`/reference/${name}.wav`);
    wanted=name;
    stopTones(name);
    audio.controls=true; audio.id='sample'; panel.replaceChildren(audio);
    audio.play().then(()=>{ if(wanted!==name||!active) audio.pause(); }).catch(()=>{});
  } else {
    const digits=current==='A'?'483-6':'729-018-584-6';
    const shown=digits.slice(0,2)+digits.slice(3,4)+digits.slice(2,3)+digits.slice(4);
    panel.replaceChildren(node('p',{class:'proof',id:'sample'},shown));
  }
  panel.hidden=false;
  report(`看 ${current}`,{active:Number(active),current});
}
button('run','打开专用对照',()=>{active=true;show();});
button('change','切换对照对象',()=>{session.current=session.current==='A'?'B':'A';syncInspection();if(active)show();else report(`看 ${session.current}`,{current:session.current});});
button('close','关闭对照',()=>{active=false;wanted=undefined;stopTones();panel.hidden=true;report('已关闭',{active:0,current:session.current});});
report('概览',{active:0,current:session.current});
